import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { StandaloneAuditRecorder } from '../../platform/audit/standalone-audit-recorder';
import { AppError, OtpRefusalError, TechnicalError } from '../../platform/common/app-errors';
import { AuthConfig } from '../../platform/config/auth-config';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, standardAccountOriginPolicy } from './account-origin';
import { AUDIT_ACTIONS, DRIVER_BANK_BINDING_DOMAIN, DRIVER_BANK_PURPOSE, OTP_IP_HMAC_DOMAIN, OTP_PROVIDER_TIMEOUT_MS, OTP_QUOTA_PURPOSES, OTP_REGISTER_SUBNET_HMAC_DOMAIN, RECOVER_ACCOUNT_PURPOSE, REGISTER_PURPOSE, RESET_PASSWORD_ADMIN_PURPOSE, RESET_PASSWORD_PURPOSE, SHOP_BANK_BINDING_DOMAIN, SHOP_BANK_PURPOSE } from './auth-constants';
import { AUTH_CONFIG } from './auth-config.provider';
import { computeOtpDigest, digestsEqual, generateOtp } from './otp';
import { registerSubnetOf } from './otp-client-ip';
import { otpIpLockKey, otpPhoneLockKey } from './otp-lane-lock';
import { OtpPolicy, OtpPolicyRepository } from './otp-policy-repository';
import { isQueuedReceipt, OTP_PROVIDER, OtpDelivery, OtpProvider } from './otp-provider';
import { digestToken, generateToken } from './tokens';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { VerificationRepository } from './verification-repository';

export interface OtpRequestResult {
  readonly verification_id: string;
  readonly expires_in_seconds: number;
  readonly resend_after_seconds: number;
  readonly delivery_status?: 'PENDING_DELIVERY';
}

export interface OtpDeliveryStatus {
  readonly delivery_status: 'SENT' | 'PENDING_DELIVERY' | 'UNCERTAIN' | 'FAILED' | 'EXPIRED' | 'CLOSED';
}

export interface OtpVerifyResult {
  readonly verification_token: string;
  readonly purpose: string;
  readonly expires_in_seconds: number;
}

export interface OtpRequestOnce {
  run(prepare: (context: TransactionContext) => Promise<OtpRequestResult>): Promise<{ readonly replayed: boolean; readonly result: OtpRequestResult }>;
}

type BankScope = 'DRIVER' | 'SHOP';
const RESET_FAMILY_PURPOSES: ReadonlySet<string> = new Set([RESET_PASSWORD_PURPOSE, RESET_PASSWORD_ADMIN_PURPOSE, RECOVER_ACCOUNT_PURPOSE]);
const bankPurposeOf = (scope: BankScope): string => (scope === 'SHOP' ? SHOP_BANK_PURPOSE : DRIVER_BANK_PURPOSE);

type VerifyOutcome =
  | { readonly kind: 'verified'; readonly token: string }
  | { readonly kind: 'wrong'; readonly attemptsRemaining: number }
  | { readonly kind: 'locked'; readonly justLocked: boolean }
  | { readonly kind: 'expired' }
  | { readonly kind: 'rejected'; readonly code: 'OTP_INVALID' | 'OTP_ALREADY_USED' };

function quotaPurposesOf(purpose: string): readonly string[] {
  return purpose === REGISTER_PURPOSE ? [REGISTER_PURPOSE] : OTP_QUOTA_PURPOSES.filter((p) => p !== REGISTER_PURPOSE);
}

@Injectable()
export class VerificationService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly verifications: VerificationRepository,
    private readonly recorder: StandaloneAuditRecorder,
    private readonly policies: OtpPolicyRepository,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(OTP_PROVIDER) private readonly provider: OtpProvider,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly policy: AccountOriginPolicy = standardAccountOriginPolicy(),
    @Optional() private readonly systemSettings?: SystemSettingsReader,
  ) {}

  async requestOtp(phoneNormalized: string, purpose: string, clientIp: string, issueWhileOff?: boolean, bindingDigest: string | null = null, once?: OtpRequestOnce): Promise<OtpRequestResult> {
    if (
      purpose === REGISTER_PURPOSE &&
      issueWhileOff !== true &&
      this.systemSettings !== undefined &&
      !(await this.systemSettings.registrationOtpRequired())
    ) {
      throw new AppError('PHONE_VERIFICATION_NOT_REQUIRED');
    }
    const assertReady = async (): Promise<void> => {
      const readiness = await this.provider.assertReady?.(phoneNormalized, purpose === REGISTER_PURPOSE ? 'REGISTER' : 'ACCOUNT');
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
    const subnetHmac = purpose === REGISTER_PURPOSE ? this.#subnetHmac(clientIp) : undefined;
    let policy: OtpPolicy | undefined;

    const prepare = async (context: TransactionContext): Promise<OtpRequestResult> => {
      if (once !== undefined) {
        await assertReady();
      }
      await this.verifications.lockLane(context, otpPhoneLockKey(phoneNormalized));
      const reserved = await this.#reserveQuota(context, phoneNormalized, ipHmac, subnetHmac, quotaPurposesOf(purpose));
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
      return once !== undefined && this.provider.assertReady !== undefined ? { ...ack, delivery_status: 'PENDING_DELIVERY' } : ack;
    };
    if (once === undefined) {
      await this.transactions.withTransaction(prepare);
    } else {
      const done = await once.run(prepare);
      if (done.replayed) {
        return done.result;
      }
    }
    const resendSeconds = (policy as OtpPolicy).values.cooldown_seconds;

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
        throw error;
      }
      throw new TechnicalError('unavailable', 'OTP delivery failed');
    }

    if (queued) {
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
      throw new TechnicalError('unavailable', 'OTP challenge was superseded');
    }

    return {
      verification_id: verificationId,
      expires_in_seconds: this.config.otpTtlSeconds,
      resend_after_seconds: resendSeconds,
    };
  }

  async requestResetOtp(
    phoneNormalized: string,
    isEligible: (context: TransactionContext) => Promise<boolean>,
    purpose: string,
    clientIp: string,
  ): Promise<OtpRequestResult> {
    const sender = this.provider.sendResetOtp?.bind(this.provider);
    if (sender === undefined) {
      throw new TechnicalError('unavailable', 'Password reset OTP is not available');
    }
    const readiness = await this.provider.assertReady?.(phoneNormalized, 'ACCOUNT');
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
      const policy = await this.#reserveQuota(context, phoneNormalized, ipHmac, undefined, quotaPurposesOf(RESET_PASSWORD_PURPOSE));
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

  async #reserveQuota(context: TransactionContext, phoneNormalized: string, ipHmac: string, subnetHmac: string | undefined, purposes: readonly string[]): Promise<OtpPolicy> {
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
      const count = await this.verifications.countPhoneChallenges(context, phoneNormalized, window.seconds, purposes);
      if (count >= window.limit) {
        const retry = await this.verifications.phoneRetryAfter(context, phoneNormalized, window.seconds, count, window.limit, purposes);
        throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: window.reason, retry_after_seconds: retry }, retry);
      }
    }
    await this.policies.lockIp(context, otpIpLockKey(ipHmac));
    const ipCount = await this.policies.countIpSince(context, ipHmac, 3600);
    if (ipCount >= limits.ip_per_hour) {
      const retry = await this.policies.ipRetryAfter(context, ipHmac, 3600, ipCount, limits.ip_per_hour);
      throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: 'IP_HOUR', retry_after_seconds: retry }, retry);
    }
    if (subnetHmac !== undefined) {
      await this.policies.lockIp(context, otpIpLockKey(subnetHmac));
      const subnetLimit = policy.quotas.register_subnet_per_hour;
      const subnetCount = await this.policies.countIpSince(context, subnetHmac, 3600);
      if (subnetCount >= subnetLimit) {
        const retry = await this.policies.ipRetryAfter(context, subnetHmac, 3600, subnetCount, subnetLimit);
        throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: 'IP_HOUR', retry_after_seconds: retry }, retry);
      }
      await this.policies.insertIpRequest(context, randomUUID(), subnetHmac);
    }
    await this.policies.insertIpRequest(context, randomUUID(), ipHmac);
    await this.policies.pruneIpRequests(context);
    return policy;
  }

  #ipHmac(clientIdentity: string): string {
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([OTP_IP_HMAC_DOMAIN, clientIdentity]));
  }

  #subnetHmac(clientIdentity: string): string {
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([OTP_REGISTER_SUBNET_HMAC_DOMAIN, registerSubnetOf(clientIdentity)]));
  }

  async getDelivery(verificationId: string): Promise<OtpDeliveryStatus> {
    const view = await this.transactions.withTransaction((context) => this.verifications.deliveryView(context, verificationId));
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

  bankBindingDigest(bankCode: string, accountNumber: string, accountHolder: string, scope: 'DRIVER' | 'SHOP' = 'DRIVER'): string {
    const domain = scope === 'SHOP' ? SHOP_BANK_BINDING_DOMAIN : DRIVER_BANK_BINDING_DOMAIN;
    return this.config.otpHmacKey.hmacSha256Hex(JSON.stringify([domain, bankCode, accountNumber, accountHolder]));
  }

  async requestBankOtp(phoneNormalized: string, clientIp: string, bankBindingDigest: string, scope: BankScope = 'DRIVER', once?: OtpRequestOnce): Promise<OtpRequestResult> {
    return this.requestOtp(phoneNormalized, bankPurposeOf(scope), clientIp, undefined, bankBindingDigest, once);
  }

  async verifyBankOtp(phoneNormalized: string, verificationId: string, otp: string, requestId: string, scope: BankScope = 'DRIVER'): Promise<OtpVerifyResult> {
    const purpose = bankPurposeOf(scope);
    const owner = await this.transactions.withTransaction((context) => this.verifications.challengeOwner(context, verificationId));
    if (owner === undefined || owner.purpose !== purpose || owner.phoneNormalized !== phoneNormalized) {
      throw new AppError('OTP_INVALID');
    }
    return this.verifyOtp(verificationId, otp, requestId, purpose);
  }

  async spendBankProof(context: TransactionContext, token: string, phoneNormalized: string, bankBindingDigest: string, scope: BankScope = 'DRIVER'): Promise<void> {
    const proof = await this.verifications.lockProofByDigest(context, digestToken(token));
    if (proof === undefined || proof.purpose !== bankPurposeOf(scope) || proof.phoneNormalized !== phoneNormalized) {
      throw new AppError('OTP_INVALID');
    }
    if (proof.consumed || proof.invalidated) {
      throw new AppError('OTP_ALREADY_USED');
    }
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
    if (row === undefined || row.purpose !== purpose) {
      return { kind: 'rejected', code: 'OTP_INVALID' };
    }
    const nowMs = await freshClockMs(context);

    const undelivered = RESET_FAMILY_PURPOSES.has(row.purpose) && row.status === 'PENDING_DELIVERY';
    const status = undelivered ? 'PENDING' : row.status;

    switch (status) {
      case 'VERIFIED':
      case 'INVALIDATED':
        return { kind: 'rejected', code: 'OTP_ALREADY_USED' };
      case 'LOCKED':
        return { kind: 'locked', justLocked: false };
      case 'PENDING_DELIVERY':
      case 'DELIVERY_FAILED':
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
    if (undelivered || !digestsEqual(expected, row.otpDigest)) {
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
    }
  }
}
