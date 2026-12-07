import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { OtpPolicyRepository } from '../../accounts/auth/otp-policy-repository';
import { VerificationRepository } from '../../accounts/auth/verification-repository';
import { AppError, OtpRefusalError, TechnicalError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { SmsGatewayConfig } from '../../platform/config/sms-gateway-config';
import { CryptoError } from '../../platform/crypto/crypto-error';
import { safeCauseOf } from '../../platform/common/safe-cause';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { Keyring } from '../../platform/crypto/keyring';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionError } from '../../platform/transaction/transaction-error';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  renderOtpSms,
  SMS_ACK_RESULTS,
  SMS_ERROR_CODE_PATTERN,
  SMS_MIN_REMAINING_SECONDS,
  SmsAckResult,
  SmsPurpose,
} from './sms-gateway-constants';
import { ClaimedJob, JobOwner, SmsGatewayRepository } from './sms-gateway-repository';
import { OpsTelemetryRepository } from '../../admin/ops/ops-telemetry-repository';
import { OpsGatewayUpdate } from '../../admin/ops/ops-gateway-update';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { ClaimInput, HeartbeatTelemetry } from './sms-gateway-validation';

export interface SmsDelivery {
  readonly verificationId: string;
  readonly purpose: SmsPurpose;
  readonly ttlSeconds: number;
}

export interface ActivationSmsDelivery {
  readonly challengeId: string;
  readonly ttlSeconds: number;
}

export interface Readiness {
  /** False when the recipient policy (allowlist) excludes the number: the caller must not queue anything. */
  readonly deliverable: boolean;
}

/** What the gateway receives for one claimed job. The only place where the plaintext message leaves the server. */
export interface ClaimedMessage {
  readonly jobId: string;
  readonly attemptId: string;
  readonly to: string;
  readonly text: string;
  readonly leaseSeconds: number;
  readonly expiresAt: string;
}

/** Holder so the keyring (optional in AppConfig) is resolved once and failure is explicit. */
@Injectable()
export class SmsKeyringHolder {
  readonly keyring: Keyring;

  constructor(@Inject(APP_CONFIG) appConfig: AppConfig) {
    if (appConfig.crypto === undefined) {
      throw new TechnicalError('internal', 'Keyring is required');
    }
    this.keyring = appConfig.crypto;
  }
}

const DAY_SECONDS = 86_400;

/** The refusals of the readiness gate, by the fixed text of the error, as fixed log causes. */
const GATE_CAUSES: ReadonlyMap<string, string> = new Map([
  ['SMS sending is disabled', 'SENDING_DISABLED'],
  ['No SMS gateway is online', 'NO_GATEWAY_ONLINE'],
  ['Recipient is not allowed', 'RECIPIENT_NOT_ALLOWED'],
  ['OTP challenge is no longer waiting for delivery', 'NOT_WAITING_FOR_DELIVERY'],
]);

/**
 * The OTP queue (issue #102). The backend is the only place that creates an OTP and the only place that composes the SMS: the
 * gateway can neither choose the text nor the recipient. A job is handed out at most ONCE (no automatic retry): whatever
 * happens after a claim is reported as SENT, FAILED or UNKNOWN, and a challenge whose SMS may or may not have left stays
 * usable (UNKNOWN) instead of being resent. The sealed message is erased from the row the moment the job is final.
 */
@Injectable()
export class SmsQueueService {
  private readonly config: SmsGatewayConfig;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly repository: SmsGatewayRepository,
    private readonly verifications: VerificationRepository,
    private readonly policies: OtpPolicyRepository,
    private readonly telemetry: OpsTelemetryRepository,
    private readonly updates: OpsGatewayUpdate,
    @Inject(APP_CONFIG) appConfig: AppConfig,
    private readonly keyring: SmsKeyringHolder,
    // Operational log only (no phone, no code): why a registration OTP was refused before it was written.
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {
    if (appConfig.smsGateway === undefined) {
      throw new TechnicalError('internal', 'SMS gateway is not configured');
    }
    this.config = appConfig.smsGateway;
  }

  get settings(): SmsGatewayConfig {
    return this.config;
  }

  /**
   * Checks that a message could be queued right now, WITHOUT looking at any account, so that the answer is identical for a
   * registered and an unregistered number: kill switch, a ready gateway and the whole-gateway daily cap. The per-phone and per-IP
   * quotas are NOT checked here: they are reserved atomically with the challenge row (VerificationService). Throws 503 (not ready)
   * or 429 (the cap).
   */
  async assertReady(phoneNormalized: string): Promise<Readiness> {
    try {
      const readiness = await this.transactions.withTransaction(async (context) => {
        await this.#gate(context);
        return { deliverable: this.#recipientAllowed(phoneNormalized) };
      });
      if (!readiness.deliverable) {
        this.#logRefusal('RECIPIENT');
      }
      return readiness;
    } catch (error) {
      this.#logRefusal('READINESS', error);
      throw error;
    }
  }

  /**
   * Bounded operational log of a refusal: a fixed stage and a fixed cause from the closed table below (or a transaction reason);
   * never the phone, the code, a message or any provider text.
   */
  #logRefusal(stage: 'READINESS' | 'RECIPIENT' | 'ENQUEUE', error?: unknown): void {
    const cause =
      error === undefined
        ? undefined
        : error instanceof TransactionError
          ? error.reason
          : error instanceof TechnicalError
            ? (GATE_CAUSES.get(error.message) ?? 'OTHER_TECHNICAL')
            : 'OTHER';
    this.logger?.log('warn', 'otp_request_refused', {
      stage,
      ...(cause === undefined ? {} : { cause }),
      ...(error === undefined ? {} : safeCauseOf(error)),
    });
  }

  /** Queues the fixed OTP message for an already committed PENDING_DELIVERY challenge. */
  async enqueue(phoneNormalized: string, otp: string, delivery: SmsDelivery): Promise<void> {
    if (!this.#recipientAllowed(phoneNormalized)) {
      const refusal = new TechnicalError('unavailable', 'Recipient is not allowed');
      this.#logRefusal('ENQUEUE', refusal);
      throw refusal;
    }
    const jobId = randomUUID();
    const plaintext = Buffer.from(
      JSON.stringify({ to: phoneNormalized, text: renderOtpSms(delivery.purpose, otp, delivery.ttlSeconds) }),
      'utf8',
    );
    const version = this.keyring.keyring.active();
    const sealed = version.sealSmsPayload(jobId, plaintext);
    plaintext.fill(0);

    let inserted: boolean;
    try {
      inserted = await this.transactions.withTransaction(async (context) => {
        await this.repository.lockEnqueue(context);
        // Re-checked under the lock: the global cap and the kill switch cannot be raced past by concurrent requests.
        await this.#gate(context);
        return this.repository.insertJob(context, {
          jobId,
          verificationId: delivery.verificationId,
          purpose: delivery.purpose,
          phoneNormalized,
          sealed: { ...sealed, keyId: version.id },
        });
      });
    } catch (error) {
      this.#logRefusal('ENQUEUE', error);
      throw error;
    }
    if (!inserted) {
      // The challenge was superseded or already queued: nothing was written, so nothing may be reported as accepted.
      const refusal = new TechnicalError('unavailable', 'OTP challenge is no longer waiting for delivery');
      this.#logRefusal('ENQUEUE', refusal);
      throw refusal;
    }
  }

  /**
   * Queues the fixed ADMIN_ACTIVATION message for an already committed PENDING_DELIVERY activation challenge. Same kill switch,
   * online gateway, global cap and recipient policy as the account OTPs; the per-phone caps belong to the activation's own
   * limiter (per invitation). Any refusal throws BEFORE anything is stored, so the caller knows nothing was queued.
   */
  async enqueueActivation(phoneNormalized: string, otp: string, delivery: ActivationSmsDelivery): Promise<void> {
    if (!this.#recipientAllowed(phoneNormalized)) {
      throw new TechnicalError('unavailable', 'Recipient is not allowed');
    }
    const jobId = randomUUID();
    const plaintext = Buffer.from(
      JSON.stringify({ to: phoneNormalized, text: renderOtpSms('ADMIN_ACTIVATION', otp, delivery.ttlSeconds) }),
      'utf8',
    );
    const version = this.keyring.keyring.active();
    const sealed = version.sealSmsPayload(jobId, plaintext);
    plaintext.fill(0);
    const inserted = await this.transactions.withTransaction(async (context) => {
      await this.repository.lockEnqueue(context);
      await this.#gate(context);
      return this.repository.insertActivationJob(context, {
        jobId,
        challengeId: delivery.challengeId,
        phoneNormalized,
        sealed: { ...sealed, keyId: version.id },
      });
    });
    if (!inserted) {
      throw new TechnicalError('unavailable', 'Activation challenge is no longer waiting for delivery');
    }
  }

  async #markPending(context: TransactionContext, owner: JobOwner): Promise<void> {
    if (owner.kind === 'ACTIVATION') {
      await this.repository.activationMarkPending(context, owner.id);
    } else {
      await this.verifications.markPending(context, owner.id);
    }
  }

  async #failDelivery(context: TransactionContext, owner: JobOwner): Promise<void> {
    if (owner.kind === 'ACTIVATION') {
      await this.repository.activationFailDelivery(context, owner.id);
    } else {
      await this.verifications.failDelivery(context, owner.id);
    }
  }

  /**
   * Kill switch, a ready gateway and the SYSTEM-configured whole-gateway daily cap (rolling 24 hours, counting EVERY queued SMS:
   * account OTPs and the administrators' activation SMS alike). The queue methods call it under the enqueue lock, so concurrent
   * requests of any purpose cannot pass the cap together.
   */
  async #gate(context: TransactionContext): Promise<void> {
    if (!(await this.repository.sendingEnabled(context))) {
      throw new TechnicalError('unavailable', 'SMS sending is disabled');
    }
    if ((await this.repository.countReadyDevices(context, this.config.onlineWindowSeconds)) < 1) {
      throw new TechnicalError('unavailable', 'No SMS gateway is online');
    }
    const limit = (await this.policies.read(context)).values.global_per_day;
    if ((await this.repository.countJobsSince(context, DAY_SECONDS)) >= limit) {
      throw new OtpRefusalError('OTP_RATE_LIMITED', { reason: 'GLOBAL_DAY' });
    }
  }

  #recipientAllowed(phoneNormalized: string): boolean {
    return this.config.recipientMode === 'OPEN' || this.config.allowlist.has(phoneNormalized);
  }

  // --- gateway side ----------------------------------------------------------------------------------------------

  /** Heartbeat of a paired device; the answer tells it whether sending is enabled at all (the kill switch). */
  async heartbeat(
    deviceId: string,
    input: { appVersion: string | null; appVersionCode?: number | null; smsPermission: boolean | null; paused: boolean | null; telemetry?: HeartbeatTelemetry },
  ): Promise<{ sendingEnabled: boolean; pollSeconds: number; update: JsonObject | null }> {
    return this.transactions.withTransaction(async (context) => {
      const { telemetry, appVersionCode, ...device } = input;
      if (!(await this.repository.recordHeartbeat(context, { deviceId, ...device }))) {
        throw new AppError('GATEWAY_UNAUTHORIZED');
      }
      // M13: what the phone says about itself (battery, charging, SIM, results waiting). Only what was sent is stored; nothing is inferred.
      if (telemetry !== undefined) {
        await this.telemetry.recordTelemetry(context, deviceId, telemetry);
      }
      // M13: a newer GATEWAY release, offered with the server's own reading of whether this phone may take it now (idle, nothing unreported). Never offered mid-task.
      const update = await this.updates.offer(context, deviceId, appVersionCode ?? null, input.paused);
      return { sendingEnabled: await this.repository.sendingEnabled(context), pollSeconds: this.config.pollSeconds, update };
    });
  }

  /** Hands out at most one job. Expired work is closed first so that no stale OTP is ever delivered. */
  async claim(deviceId: string, device: ClaimInput): Promise<{ sendingEnabled: boolean; message: ClaimedMessage | undefined }> {
    const attemptId = device.claimRequestId ?? randomUUID();
    return this.transactions.withTransaction(async (context) => {
      if (!(await this.repository.recordHeartbeat(context, { deviceId, appVersion: null, smsPermission: device.smsPermission, paused: device.paused }))) {
        throw new AppError('GATEWAY_UNAUTHORIZED');
      }
      await this.#closeExpired(context);
      const sendingEnabled = await this.repository.sendingEnabled(context);
      if (!sendingEnabled || device.paused === true || device.smsPermission === false) {
        return { sendingEnabled, message: undefined };
      }

      let job: ClaimedJob | undefined;
      if (device.claimRequestId !== null && device.claimRequestId !== undefined) {
        const existing = await this.repository.findJobByAttempt(context, attemptId);
        if (existing !== undefined) {
          if (existing.claimedBy !== deviceId) {
            throw new AppError('GATEWAY_CLAIM_CONFLICT');
          }
          if (existing.status === 'CLAIMED' && existing.sealed !== null && existing.leaseActive) {
            job = {
              jobId: existing.jobId,
              attemptId: existing.attemptId,
              purpose: existing.purpose,
              sealed: existing.sealed,
              expiresAtMs: existing.expiresAtMs,
              leaseExpiresAtMs: existing.leaseExpiresAtMs,
            };
          } else {
            // Attempt concluded or lease expired: no active message for this attempt.
            return { sendingEnabled, message: undefined };
          }
        }
      }

      if (job === undefined) {
        job = await this.repository.claimNext(context, { deviceId, attemptId, leaseSeconds: this.config.leaseSeconds });
      }

      if (job === undefined) {
        return { sendingEnabled, message: undefined };
      }
      const version = this.keyring.keyring.version(job.sealed.keyId);
      if (version === undefined) {
        throw new TechnicalError('internal', 'SMS payload key is not available');
      }
      let opened: { to: string; text: string };
      try {
        const plaintext = version.openSmsPayload(job.jobId, job.sealed);
        opened = JSON.parse(plaintext.toString('utf8')) as { to: string; text: string };
        plaintext.fill(0);
      } catch (error) {
        if (error instanceof CryptoError) {
          throw new TechnicalError('internal', 'SMS payload could not be opened');
        }
        throw new TechnicalError('internal', 'SMS payload is malformed');
      }
      return {
        sendingEnabled,
        message: {
          jobId: job.jobId,
          attemptId: job.attemptId,
          to: opened.to,
          text: opened.text,
          leaseSeconds: this.config.leaseSeconds,
          expiresAt: new Date(job.expiresAtMs).toISOString(),
        },
      };
    });
  }

  /**
   * Closes work that can no longer be sent, WITHOUT any gateway polling (review finding B2): QUEUED jobs whose OTP is (almost) gone
   * become EXPIRED and CLAIMED jobs whose lease ran out become UNKNOWN; in both cases the sealed message is erased and nothing is
   * ever resent. Idempotent and safe to run from several processes at once: each row is closed by one conditional UPDATE.
   */
  async sweep(): Promise<{ readonly closed: number }> {
    return this.transactions.withTransaction((context) => this.#closeExpired(context));
  }

  async #closeExpired(context: TransactionContext): Promise<{ readonly closed: number }> {
    const expired = await this.repository.expireQueued(context, SMS_MIN_REMAINING_SECONDS);
    for (const owner of expired) {
      await this.#failDelivery(context, owner);
    }
    const unknown = await this.repository.expireLeases(context);
    for (const owner of unknown) {
      await this.#markPending(context, owner);
    }
    return { closed: expired.length + unknown.length };
  }

  /**
   * Idempotent acknowledgement. The same result twice is a no-op; UNKNOWN may be refined to SENT or FAILED; a contradictory final
   * result is a 409. The challenge follows the job: SENT/UNKNOWN make it verifiable, FAILED closes it.
   */
  async acknowledge(
    deviceId: string,
    jobId: string,
    input: { attemptId: string; result: SmsAckResult; errorCode: string | null },
  ): Promise<{ status: string }> {
    if (!SMS_ACK_RESULTS.includes(input.result) || (input.errorCode !== null && !SMS_ERROR_CODE_PATTERN.test(input.errorCode))) {
      throw new AppError('GATEWAY_ACK_CONFLICT');
    }
    return this.transactions.withTransaction(async (context) => {
      const job = await this.repository.lockJobForAck(context, jobId);
      if (job === undefined || job.attemptId !== input.attemptId || job.claimedBy !== deviceId) {
        throw new AppError('GATEWAY_JOB_NOT_FOUND');
      }
      if (input.result === 'DELIVERED') {
        if (job.status !== 'SENT') {
          throw new AppError('GATEWAY_ACK_CONFLICT');
        }
        await this.repository.markDelivered(context, jobId);
        return { status: job.status };
      }
      if (job.status === input.result) {
        return { status: job.status };
      }
      const allowed =
        job.status === 'CLAIMED' || (job.status === 'UNKNOWN' && (input.result === 'SENT' || input.result === 'FAILED'));
      if (!allowed) {
        throw new AppError('GATEWAY_ACK_CONFLICT');
      }
      await this.repository.finishJob(context, jobId, input.result, input.errorCode);
      if (input.result === 'FAILED') {
        await this.#failDelivery(context, job.owner);
      } else {
        await this.#markPending(context, job.owner);
      }
      return { status: input.result };
    });
  }
}
