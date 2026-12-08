import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { StandaloneAuditRecorder } from '../../platform/audit/standalone-audit-recorder';
import { AppError, OtpRefusalError, TechnicalError } from '../../platform/common/app-errors';
import { AuthConfig } from '../../platform/config/auth-config';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, standardAccountOriginPolicy } from './account-origin';
import { AUDIT_ACTIONS, DRIVER_BANK_BINDING_DOMAIN, DRIVER_BANK_PURPOSE, OTP_IP_HMAC_DOMAIN, OTP_PROVIDER_TIMEOUT_MS, REGISTER_PURPOSE, RESET_PASSWORD_PURPOSE, SHOP_BANK_BINDING_DOMAIN, SHOP_BANK_PURPOSE } from './auth-constants';
import { AUTH_CONFIG } from './auth-config.provider';
import { computeOtpDigest, digestsEqual, generateOtp } from './otp';
import { otpIpLockKey, otpPhoneLockKey } from './otp-lane-lock';
import { OtpPolicy, OtpPolicyRepository } from './otp-policy-repository';
import { isQueuedReceipt, OTP_PROVIDER, OtpDelivery, OtpProvider } from './otp-provider';
import { digestToken, generateToken } from './tokens';
import { UserRepository } from './user-repository';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { VerificationRepository } from './verification-repository';

/**
 * `delivery_status` is present ONLY when the code was accepted into the SMS queue and is NOT sent yet (PENDING_DELIVERY): the
 * code cannot be verified until the phone reports it (GET /auth/phone-verifications/:id). A synchronous provider omits the
 * field, which keeps the original response shape.
 */
export interface OtpRequestResult {
  readonly verification_id: string;
  readonly expires_in_seconds: number;
  readonly resend_after_seconds: number;
  readonly delivery_status?: 'PENDING_DELIVERY';
}

/** SENT | PENDING_DELIVERY | UNCERTAIN (the SMS may or may not have left; the code can still be used) | FAILED | EXPIRED | CLOSED */
export interface OtpDeliveryStatus {
  readonly delivery_status: 'SENT' | 'PENDING_DELIVERY' | 'UNCERTAIN' | 'FAILED' | 'EXPIRED' | 'CLOSED';
}

export interface OtpVerifyResult {
  readonly verification_token: string;
  readonly purpose: string;
  readonly expires_in_seconds: number;
}

/**
 * Makes the DATABASE part of a code request (quota, supersession of the live challenge, the new challenge row) run once per Idempotency-Key: `run` executes
 * `prepare` inside the caller's idempotent transaction and says whether the answer was replayed. A replay returns the first answer and issues and sends nothing.
 */
export interface OtpRequestOnce {
  run(prepare: (context: TransactionContext) => Promise<OtpRequestResult>): Promise<{ readonly replayed: boolean; readonly result: OtpRequestResult }>;
}

type BankScope = 'DRIVER' | 'SHOP';
const bankPurposeOf = (scope: BankScope): string => (scope === 'SHOP' ? SHOP_BANK_PURPOSE : DRIVER_BANK_PURPOSE);

type VerifyOutcome =
  | { readonly kind: 'verified'; readonly token: string }
  | { readonly kind: 'wrong'; readonly attemptsRemaining: number }
  | { readonly kind: 'locked'; readonly justLocked: boolean }
  | { readonly kind: 'expired' }
  | { readonly kind: 'rejected'; readonly code: 'OTP_INVALID' | 'OTP_ALREADY_USED' };

/**
 * OTP request and verification (task sections 7, 8 and 11 to 13).
 *
 * Request: short transaction (lane lock, cooldown, PENDING_DELIVERY row), COMMIT, provider call OUTSIDE any
 * transaction, then a short transaction to PENDING (or a best-effort DELIVERY_FAILED and a sanitized 503).
 * Verify: ONE transaction that locks the row, reads the database clock after the lock and either counts a
 * wrong attempt or verifies and creates the proof. A wrong attempt and a LOCKED transition must COMMIT, so
 * the transaction returns an outcome and the typed error is thrown after the commit.
 */
@Injectable()
export class VerificationService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly verifications: VerificationRepository,
    private readonly users: UserRepository,
    private readonly recorder: StandaloneAuditRecorder,
    // The SYSTEM-configured OTP limits (issue #117): read in the transaction of every request, so a change applies at once.
    private readonly policies: OtpPolicyRepository,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(OTP_PROVIDER) private readonly provider: OtpProvider,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly policy: AccountOriginPolicy = standardAccountOriginPolicy(),
    // The SYSTEM settings; optional only so that a unit harness without a database can build the service.
    @Optional() private readonly systemSettings?: SystemSettingsReader,
  ) {}

  async requestOtp(phoneNormalized: string, purpose: string, clientIp: string, issueWhileOff?: boolean, bindingDigest: string | null = null, once?: OtpRequestOnce): Promise<OtpRequestResult> {
    // SYSTEM turned the registration OTP off: no code is issued (nothing is sent, no SMS is spent). The application registers
    // without a proof; the SMS gateway itself stays on for the other purposes. The recovery of a locked account has its own request.
    // The switch is for the REGISTRATION code only: the owner's erasure code (purpose ACCOUNT_DELETE) is never skipped by it.
    // WEB production always proves its phone (its registration is refused without a proof while the switch is off), so the caller
    // passes issueWhileOff for it and its code is issued in both states. Every other request is unchanged.
    if (
      purpose === REGISTER_PURPOSE &&
      issueWhileOff !== true &&
      this.systemSettings !== undefined &&
      !(await this.systemSettings.registrationOtpRequired())
    ) {
      throw new AppError('PHONE_VERIFICATION_NOT_REQUIRED');
    }
    // A provider with a queue (the SMS gateway) says BEFORE anything is written whether it can take a message at all. With an Idempotency-Key (`once`) this runs
    // INSIDE the idempotent callback, only when a NEW challenge is really created: the key, the fingerprint and a replay are decided first, so a retry of a request whose
    // challenge exists gets the first answer even when the gateway is off or a cap is reached since, and a missing key or another payload is refused as such.
    const assertReady = async (): Promise<void> => {
      const readiness = await this.provider.assertReady?.(phoneNormalized, REGISTER_PURPOSE);
      if (readiness !== undefined && !readiness.deliverable) {
        throw new TechnicalError('unavailable', 'OTP delivery is not available for this number');
      }
    };
    if (once === undefined) {
      await assertReady();
    }
    const verificationId = randomUUID();
    const otp = generateOtp();
    const otpDigest = computeOtpDigest(this.config.otpHmacKey, verificationId, phoneNormalized, purpose, otp);
    const ipHmac = this.#ipHmac(clientIp);
    let policy: OtpPolicy | undefined;

    const prepare = async (context: TransactionContext): Promise<OtpRequestResult> => {
      if (once !== undefined) {
        await assertReady();
      }
      await this.verifications.lockLane(context, otpPhoneLockKey(phoneNormalized));
      // The registration code refuses a registered phone; the owner's erasure code (purpose ACCOUNT_DELETE) is sent TO the registered account.
      if (purpose === REGISTER_PURPOSE && (await this.users.isPhoneRegistered(context, 'APP_USER', phoneNormalized))) {
        // A locked account whose owner asked for its deletion can be recovered (OTP + a new password): the app opens that flow.
        const existing = await this.users.findByPhone(context, 'APP_USER', phoneNormalized);
        throw new AppError(
          existing?.status === 'DISABLED' && existing.lockReason === 'DELETE_REQUEST' ? 'ACCOUNT_RECOVERY_AVAILABLE' : 'PHONE_ALREADY_REGISTERED',
        );
      }
      const reserved = await this.#reserveQuota(context, phoneNormalized, ipHmac);
      policy = reserved;
      await this.verifications.invalidateLive(context, phoneNormalized, purpose);
      await this.verifications.insertPendingDelivery(context, {
        verificationId,
        phoneNormalized,
        purpose,
        otpDigest,
        otpTtlSeconds: this.config.otpTtlSeconds,
        resendSeconds: reserved.values.cooldown_seconds,
        bindingDigest,
      });
      const ack: OtpRequestResult = { verification_id: verificationId, expires_in_seconds: this.config.otpTtlSeconds, resend_after_seconds: reserved.values.cooldown_seconds };
      // With an Idempotency-Key the acknowledgement is stored BEFORE the provider is called, so it carries what the first answer will say: a provider with a queue (the SMS
      // gateway, the one that has a readiness check) only ACCEPTS the message, so the code waits for delivery. A replay returns this stored acknowledgement unchanged.
      return once !== undefined && this.provider.assertReady !== undefined ? { ...ack, delivery_status: 'PENDING_DELIVERY' } : ack;
    };
    if (once === undefined) {
      await this.transactions.withTransaction(prepare);
    } else {
      const done = await once.run(prepare);
      if (done.replayed) {
        // The same Idempotency-Key: the first acknowledgement exactly as stored, whatever became of the delivery since (that is what the delivery check endpoint
        // answers), and no second challenge, no second SMS.
        return done.result;
      }
    }
    const resendSeconds = (policy as OtpPolicy).values.cooldown_seconds;

    // Committed. The provider is called with no transaction open.
    let queued = false;
    try {
      queued = await this.#deliver(phoneNormalized, otp, {
        verificationId,
        purpose: REGISTER_PURPOSE,
        ttlSeconds: this.config.otpTtlSeconds,
      });
    } catch (error) {
      await this.#markDeliveryFailed(verificationId);
      if (error instanceof OtpRefusalError && error.code === 'OTP_RATE_LIMITED') {
        // The whole-gateway daily cap was reached between the check and the queue (it is enforced under the queue lock): nothing was sent.
        throw error;
      }
      throw new TechnicalError('unavailable', 'OTP delivery failed');
    }

    if (queued) {
      // Only ACCEPTED into the SMS queue: the challenge stays PENDING_DELIVERY (cannot be verified) until the gateway reports.
      return {
        verification_id: verificationId,
        expires_in_seconds: this.config.otpTtlSeconds,
        resend_after_seconds: resendSeconds,
        delivery_status: 'PENDING_DELIVERY',
      };
    }

    const marked = await this.transactions.withTransaction((context) =>
      this.verifications.markPending(context, verificationId),
    );
    if (!marked) {
      // Superseded while the provider was working: this OTP can no longer be verified.
      throw new TechnicalError('unavailable', 'OTP challenge was superseded');
    }

    return {
      verification_id: verificationId,
      expires_in_seconds: this.config.otpTtlSeconds,
      resend_after_seconds: resendSeconds,
    };
  }

  /**
   * RESET_PASSWORD request (issue #102). The answer never depends on the account: a challenge row is written for EVERY number
   * (so the cooldown and the per-phone caps behave the same), and only an eligible, allowed number is actually queued.
   * Pre-flight failures (kill switch, no gateway, caps) are identical for every number. After the pre-flight a failure to queue
   * is NOT shown either: the challenge is closed and the caller still gets the generic answer.
   */
  async requestResetOtp(
    phoneNormalized: string,
    isEligible: (context: TransactionContext) => Promise<boolean>,
    // The challenge purpose (the account scope / flow it is bound to). The SMS category stays RESET_PASSWORD for all of them.
    purpose: string,
    clientIp: string,
  ): Promise<OtpRequestResult> {
    const sender = this.provider.sendResetOtp?.bind(this.provider);
    if (sender === undefined) {
      throw new TechnicalError('unavailable', 'Password reset OTP is not available');
    }
    const readiness = await this.provider.assertReady?.(phoneNormalized, RESET_PASSWORD_PURPOSE);
    if (readiness === undefined) {
      throw new TechnicalError('unavailable', 'Password reset OTP is not available');
    }
    const verificationId = randomUUID();
    const otp = generateOtp();
    const otpDigest = computeOtpDigest(this.config.otpHmacKey, verificationId, phoneNormalized, purpose, otp);
    const ipHmac = this.#ipHmac(clientIp);
    let resendSeconds = 0;

    const eligible = await this.transactions.withTransaction(async (context) => {
      await this.verifications.lockLane(context, otpPhoneLockKey(phoneNormalized));
      const policy = await this.#reserveQuota(context, phoneNormalized, ipHmac);
      resendSeconds = policy.values.cooldown_seconds;
      await this.verifications.invalidateLive(context, phoneNormalized, purpose);
      await this.verifications.insertPendingDelivery(context, {
        verificationId,
        phoneNormalized,
        purpose,
        otpDigest,
        otpTtlSeconds: this.config.otpTtlSeconds,
        resendSeconds,
        bindingDigest: null,
      });
      return (await isEligible(context)) && readiness.deliverable;
    });

    if (eligible) {
      try {
        await this.#withTimeout(
          sender(phoneNormalized, otp, {
            verificationId,
            purpose: RESET_PASSWORD_PURPOSE,
            ttlSeconds: this.config.otpTtlSeconds,
          }),
        );
      } catch {
        await this.#markDeliveryFailed(verificationId);
      }
    }
    return {
      verification_id: verificationId,
      expires_in_seconds: this.config.otpTtlSeconds,
      resend_after_seconds: resendSeconds,
      delivery_status: 'PENDING_DELIVERY',
    };
  }

  /**
   * Issue #117: the shared, atomic quota check-and-reserve of one OTP request. It runs INSIDE the request's transaction, after the
   * PHONE lock (one lock per phone for every purpose and app) and before the challenge row is written, so two concurrent requests
   * for the same phone cannot both pass. In order: the cooldown shared by all purposes, the phone's rolling hour and day windows
   * (counted over the challenges of every purpose), then the client address's rolling hour (its own lock, always taken second; the
   * request is recorded here, and a refusal later in the transaction rolls the record back with everything else). The policy is read
   * from PostgreSQL now, so SYSTEM's change is in force for the next request. The answers never depend on any account.
   * The whole-gateway daily cap is enforced by the SMS queue under its own lock (it also counts the administrators' activation SMS).
   */
  async #reserveQuota(context: TransactionContext, phoneNormalized: string, ipHmac: string): Promise<OtpPolicy> {
    const policy = await this.policies.read(context);
    const limits = policy.values;
    const cooldown = await this.verifications.cooldownRemainingSeconds(context, phoneNormalized, limits.cooldown_seconds);
    if (cooldown !== undefined) {
      throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: 'COOLDOWN', retry_after_seconds: cooldown }, cooldown);
    }
    for (const window of [
      { reason: 'PHONE_HOUR', seconds: 3600, limit: limits.phone_per_hour },
      { reason: 'PHONE_DAY', seconds: 86_400, limit: limits.phone_per_day },
    ]) {
      const count = await this.verifications.countPhoneChallenges(context, phoneNormalized, window.seconds);
      if (count >= window.limit) {
        const retry = await this.verifications.phoneRetryAfter(context, phoneNormalized, window.seconds, count, window.limit);
        throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: window.reason, retry_after_seconds: retry }, retry);
      }
    }
    await this.policies.lockIp(context, otpIpLockKey(ipHmac));
    const ipCount = await this.policies.countIpSince(context, ipHmac, 3600);
    if (ipCount >= limits.ip_per_hour) {
      const retry = await this.policies.ipRetryAfter(context, ipHmac, 3600, ipCount, limits.ip_per_hour);
      throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: 'IP_HOUR', retry_after_seconds: retry }, retry);
    }
    await this.policies.insertIpRequest(context, randomUUID(), ipHmac);
    await this.policies.pruneIpRequests(context);
    return policy;
  }

  /** The stored identity of a client address: an HMAC of its limiter identity (IPv4, or the IPv6 /64), never the address itself. */
  #ipHmac(clientIdentity: string): string {
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([OTP_IP_HMAC_DOMAIN, clientIdentity]));
  }

  /** Delivery state of a REGISTER challenge, for the client that created it. Says nothing about any account. */
  async getDelivery(verificationId: string): Promise<OtpDeliveryStatus> {
    const view = await this.transactions.withTransaction((context) => this.verifications.deliveryView(context, verificationId));
    // The same answer for the Shipper's bank code (queued by the same gateway): it tells the app when the code can be entered.
    if (view === undefined || (view.purpose !== REGISTER_PURPOSE && view.purpose !== DRIVER_BANK_PURPOSE && view.purpose !== SHOP_BANK_PURPOSE)) {
      throw new AppError('OTP_INVALID');
    }
    if (view.status === 'PENDING_DELIVERY') {
      return { delivery_status: view.expired ? 'EXPIRED' : 'PENDING_DELIVERY' };
    }
    if (view.status === 'DELIVERY_FAILED') {
      return { delivery_status: view.jobStatus === 'EXPIRED' ? 'EXPIRED' : 'FAILED' };
    }
    if (view.status === 'PENDING') {
      return { delivery_status: view.expired ? 'EXPIRED' : view.jobStatus === 'UNKNOWN' ? 'UNCERTAIN' : 'SENT' };
    }
    return { delivery_status: 'CLOSED' };
  }

  /** The digest of the exact bank content a DRIVER_BANK code is bound to (keyed by the server secret; the content itself is never stored here). */
  bankBindingDigest(bankCode: string, accountNumber: string, accountHolder: string, scope: 'DRIVER' | 'SHOP' = 'DRIVER'): string {
    const domain = scope === 'SHOP' ? SHOP_BANK_BINDING_DOMAIN : DRIVER_BANK_BINDING_DOMAIN;
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([domain, bankCode, accountNumber, accountHolder]));
  }

  /**
   * Shipper bank change (Owner decision 2026-12-07): the code goes ONLY to the phone of the signed-in account (the caller passes that phone; no
   * other number is accepted here) and the challenge is bound to the exact bank content. A later change of that content needs a new code.
   */
  async requestBankOtp(phoneNormalized: string, clientIp: string, bankBindingDigest: string, scope: BankScope = 'DRIVER', once?: OtpRequestOnce): Promise<OtpRequestResult> {
    return this.requestOtp(phoneNormalized, bankPurposeOf(scope), clientIp, undefined, bankBindingDigest, once);
  }

  /** Checks that a DRIVER_BANK challenge belongs to this phone and purpose, then verifies the code. The proof carries the challenge's binding. */
  async verifyBankOtp(phoneNormalized: string, verificationId: string, otp: string, requestId: string, scope: BankScope = 'DRIVER'): Promise<OtpVerifyResult> {
    const purpose = bankPurposeOf(scope);
    const owner = await this.transactions.withTransaction((context) => this.verifications.challengeOwner(context, verificationId));
    if (owner === undefined || owner.purpose !== purpose || owner.phoneNormalized !== phoneNormalized) {
      throw new AppError('OTP_INVALID');
    }
    return this.verifyOtp(verificationId, otp, requestId, purpose);
  }

  /**
   * The one spend point of a DRIVER_BANK proof. It runs inside the bank-save transaction, so the lock and the consumption commit or roll back
   * together with the save. Refused: an unknown token or one of another phone or purpose (OTP_INVALID), a spent or invalidated proof
   * (OTP_ALREADY_USED), an expired one (OTP_EXPIRED), and a proof issued for different bank content (BANK_OTP_MISMATCH).
   */
  async spendBankProof(context: TransactionContext, token: string, phoneNormalized: string, bankBindingDigest: string, scope: BankScope = 'DRIVER'): Promise<void> {
    const proof = await this.verifications.lockProofByDigest(context, digestToken(token));
    if (proof === undefined || proof.purpose !== bankPurposeOf(scope) || proof.phoneNormalized !== phoneNormalized) {
      throw new AppError('OTP_INVALID');
    }
    if (proof.consumed || proof.invalidated) {
      throw new AppError('OTP_ALREADY_USED');
    }
    // The clock is read AFTER the lock: the wait for the lock may have lasted past the expiry.
    if (proof.expiresAtMs <= (await freshClockMs(context))) {
      throw new AppError('OTP_EXPIRED');
    }
    if (proof.bindingDigest === null || !digestsEqual(proof.bindingDigest, bankBindingDigest)) {
      throw new AppError('BANK_OTP_MISMATCH');
    }
    await this.verifications.consumeProof(context, proof.proofId);
  }

  async verifyOtp(
    verificationId: string,
    otp: string,
    requestId: string,
    purpose: string = REGISTER_PURPOSE,
  ): Promise<OtpVerifyResult> {
    const outcome = await this.transactions.withTransaction((context) =>
      this.#verifyInTransaction(context, verificationId, otp, purpose),
    );

    switch (outcome.kind) {
      case 'verified':
        return {
          verification_token: outcome.token,
          purpose,
          expires_in_seconds: this.config.proofTtlSeconds,
        };
      case 'wrong':
        // The app shows how many tries are left on this challenge.
        throw new OtpRefusalError('OTP_INVALID', { attempts_remaining: outcome.attemptsRemaining });
      case 'expired':
        throw new AppError('OTP_EXPIRED');
      case 'rejected':
        throw new AppError(outcome.code);
      case 'locked':
        await this.recorder.recordBestEffort({
          requestId,
          actorType: 'ANONYMOUS',
          action: AUDIT_ACTIONS.otpVerify,
          resourceType: 'phone_verification',
          resourceId: verificationId,
          outcome: 'DENIED',
          reasonCode: outcome.justLocked ? 'OTP_LOCKED' : 'OTP_ALREADY_LOCKED',
        });
        // A closed challenge is NOT the send quota / cooldown (OTP_RATE_LIMITED): the app returns to the first step of its flow.
        throw new OtpRefusalError('OTP_LOCKED', { attempts_remaining: 0 });
    }
  }

  async #verifyInTransaction(
    context: TransactionContext,
    verificationId: string,
    otp: string,
    purpose: string,
  ): Promise<VerifyOutcome> {
    const row = await this.verifications.lockForVerify(context, verificationId);
    // A challenge of another purpose is indistinguishable from an unknown one: a REGISTER code never resets a password and
    // the other way round. Nothing is counted against it.
    if (row === undefined || row.purpose !== purpose) {
      return { kind: 'rejected', code: 'OTP_INVALID' };
    }
    // The clock is read AFTER the lock: the wait for the lock may have lasted past the expiry.
    const nowMs = await freshClockMs(context);

    switch (row.status) {
      case 'VERIFIED':
      case 'INVALIDATED':
        return { kind: 'rejected', code: 'OTP_ALREADY_USED' };
      case 'LOCKED':
        return { kind: 'locked', justLocked: false };
      case 'PENDING_DELIVERY':
      case 'DELIVERY_FAILED':
        // Never handed to a client as usable.
        return { kind: 'rejected', code: 'OTP_INVALID' };
      case 'PENDING':
        break;
    }

    if (row.expiresAtMs <= nowMs) {
      return { kind: 'expired' };
    }

    const expected = computeOtpDigest(
      this.config.otpHmacKey,
      row.verificationId,
      row.phoneNormalized,
      row.purpose,
      otp,
    );
    if (!digestsEqual(expected, row.otpDigest)) {
      const maxAttempts = (await this.policies.read(context)).values.max_wrong_attempts;
      const { status, attemptCount } = await this.verifications.recordWrongAttempt(context, row.verificationId, maxAttempts);
      return status === 'LOCKED' ? { kind: 'locked', justLocked: true } : { kind: 'wrong', attemptsRemaining: Math.max(0, maxAttempts - attemptCount) };
    }

    await this.verifications.markVerified(context, row.verificationId);
    const { token, digest } = generateToken();
    await this.verifications.insertProof(context, {
      proofId: randomUUID(),
      verificationId: row.verificationId,
      phoneNormalized: row.phoneNormalized,
      purpose: row.purpose,
      tokenDigest: digest,
      proofTtlSeconds: this.config.proofTtlSeconds,
      bindingDigest: row.bindingDigest,
    });
    return { kind: 'verified', token };
  }

  /** True when the provider only QUEUED the message (it is not delivered yet). */
  async #deliver(phoneNormalized: string, otp: string, delivery: OtpDelivery): Promise<boolean> {
    const result = await this.#withTimeout(
      (async () => this.provider.sendRegisterOtp(phoneNormalized, otp, delivery))(),
    );
    return isQueuedReceipt(result);
  }

  async #withTimeout<T>(call: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('provider timeout')), OTP_PROVIDER_TIMEOUT_MS);
    });
    // If the timeout wins, a later rejection of the abandoned call must not become an unhandled rejection.
    call.catch(() => undefined);
    try {
      return await Promise.race([call, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #markDeliveryFailed(verificationId: string): Promise<void> {
    try {
      await this.transactions.withTransaction((context) =>
        this.verifications.markDeliveryFailed(context, verificationId),
      );
    } catch {
      // Best effort: the row then stays PENDING_DELIVERY, which can never be verified and stops holding the
      // cooldown when it elapses. The caller still gets the sanitized 503.
    }
  }
}
