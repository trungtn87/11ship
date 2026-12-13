import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  FAILURE_LOCK_SECONDS,
  TOTP_FAILURE_LIMIT,
  TOTP_FAILURE_WINDOW_SECONDS,
} from '../admin-auth/admin-auth-constants';
import { AdminCrypto } from '../admin-auth/admin-crypto';
import { AdminFactorRepository } from '../admin-auth/admin-factor-repository';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { AdminLimitsRepository } from '../admin-auth/admin-limits-repository';
import { matchTotp } from '../admin-auth/totp';
import { AdminIdentityParticipant } from '../../accounts/auth/admin-identity-participant';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AdminAuthRateLimitError, AppError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminInvitationReader, InvitationDetail } from './admin-invitation-reader';
import { AdminOperationRepository, OperationRow } from './admin-operation-repository';
import {
  ACTOR_TYPE_SYSTEM,
  INVITATION_DEDUPE_SECONDS,
  INVITATION_REPLAY_SECONDS,
  OPERATION_ATTEMPT_LIMIT,
  OperationAction,
  PROVISIONING_AUDIT_ACTIONS,
  PROVISIONING_OPERATION_IDS,
  PROVISIONING_SCOPE_TYPE,
  RESOURCE_OPERATION,
} from './admin-provisioning-constants';
import { setBusinessLockTimeout } from './admin-provisioning-locks';
import { canonicalPayload, OperationRequest, targetOf } from './admin-provisioning-validation';
import { iso, operationView } from './admin-provisioning-views';
import { AdminSystemActor, LockedActor } from './admin-system-actor';

export interface CreatedOperation {
  readonly operation_id: string;
  readonly action: OperationAction;
  readonly status: 'PENDING';
  readonly expires_at: string;
}

type VerifyOutcome =
  | { readonly kind: 'ok'; readonly operationId: string; readonly expiresAtMs: number }
  | { readonly kind: 'limited'; readonly retryAfterSeconds: number }
  | { readonly kind: 'wrong'; readonly retryAfterSeconds: number };

export function operationBindingHolds(operation: OperationRow, actor: LockedActor): boolean {
  return (
    operation.actorUserId === actor.known.userId &&
    operation.actorSessionId === actor.session.sessionId &&
    operation.factorId === actor.factor.factorId &&
    operation.factorVersion === actor.factor.version &&
    operation.membershipVersion === actor.checked.membership.version
  );
}

export function operationTargetHolds(operation: OperationRow, target: InvitationDetail | undefined): boolean {
  if (operation.targetId === null) {
    return true;
  }
  return (
    target !== undefined &&
    target.invitationId === operation.targetId &&
    target.status === 'PENDING' &&
    target.version === operation.expectedVersion
  );
}

@Injectable()
export class AdminOperationService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly operations: AdminOperationRepository,
    private readonly invitations: AdminInvitationReader,
    private readonly identities: AdminIdentityParticipant,
    private readonly factors: AdminFactorRepository,
    private readonly limits: AdminLimitsRepository,
    private readonly limiter: AdminLimiter,
    private readonly crypto: AdminCrypto,
    private readonly audit: AuditWriter,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async createOperation(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    request: OperationRequest,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    const canonical = canonicalPayload(request);
    const { targetId, expectedVersion } = targetOf(request);
    return this.executor.execute(
      {
        scopeType: PROVISIONING_SCOPE_TYPE,
        scopeId: known.userId,
        operationId: PROVISIONING_OPERATION_IDS.createOperation,
        idempotencyKey,
        logicalRequest: { action: request.action, payload: canonical },
        replay: { kind: 'non-sensitive' },
        ttl: { replaySeconds: INVITATION_REPLAY_SECONDS, dedupeSeconds: INVITATION_DEDUPE_SECONDS },
      },
      async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const actor = await this.actor.lock(context, known, { user: 'write', factor: 'read' });
      const target = targetId === null ? undefined : await this.invitations.lockShared(context, targetId);
      const live = await this.operations.lockLive(context, known.userId);
      const nowMs = await freshClockMs(context);
      this.actor.assertLive(actor, nowMs);

      if (targetId !== null) {
        if (target === undefined) {
          throw new AppError('ADMIN_INVITATION_NOT_FOUND');
        }
        if (target.status !== 'PENDING') {
          throw new AppError('ADMIN_INVITATION_NOT_PENDING');
        }
        if (target.version !== expectedVersion) {
          throw new AppError('ADMIN_VERSION_CONFLICT');
        }
      }
      const phone =
        request.action === 'CREATE_INVITATION'
          ? request.payload.phone
          : request.action === 'REISSUE_INVITATION'
            ? target?.phoneNormalized
            : undefined;
      if (request.action === 'CREATE_INVITATION' && phone !== undefined) {
        const pending = await this.invitations.findPending(context, phone);
        if (pending !== undefined && nowMs < pending.expiresAtMs) {
          throw new AppError('ADMIN_INVITATION_PENDING_EXISTS');
        }
      }
      if (phone !== undefined && (await this.identities.findByPhone(context, phone)) !== undefined) {
        throw new AppError('ADMIN_PHONE_CONFLICT');
      }

      const { fingerprint, keyId } = this.crypto.operationFingerprint(request.action, canonical);
      let replaced: string | undefined;
      for (const operation of live) {
        if (await this.operations.replace(context, operation.operationId)) {
          replaced = operation.operationId;
        }
      }
      const operationId = randomUUID();
      const { expiresAtMs } = await this.operations.insert(context, {
        operationId,
        actorUserId: known.userId,
        actorSessionId: actor.session.sessionId,
        factorId: actor.factor.factorId,
        factorVersion: actor.factor.version,
        membershipVersion: actor.checked.membership.version,
        action: request.action,
        targetId,
        expectedVersion,
        payloadFingerprint: fingerprint,
        fingerprintKeyId: keyId,
      });
      const metadata: JsonObject = { operation_id: operationId, action: request.action };
      if (targetId !== null) {
        metadata.target_id = targetId;
      }
      if (replaced !== undefined) {
        metadata.replaced_operation_id = replaced;
      }
      await this.audit.append(context, {
        requestId: meta.requestId,
        actorType: ACTOR_TYPE_SYSTEM,
        actorId: known.userId,
        action: PROVISIONING_AUDIT_ACTIONS.operationCreated,
        resourceType: RESOURCE_OPERATION,
        resourceId: operationId,
        outcome: 'SUCCESS',
        metadata,
      });
      const created: CreatedOperation = { operation_id: operationId, action: request.action, status: 'PENDING', expires_at: iso(expiresAtMs) };
      return { status: 201, replayGuard: { operation_id: operationId }, payload: { ...created } };
      },
    );
  }

  async verify(
    sessionToken: string | undefined,
    csrfHeader: unknown,
    operationId: string,
    code: string,
    meta: { requestId: string },
  ): Promise<{ operation_id: string; status: 'VERIFIED'; expires_at: string }> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    const bucket = this.limiter.totpUserBucket(known.userId);
    const outcome = await this.transactions.withTransaction(async (context): Promise<VerifyOutcome> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const peek = await this.operations.peekTarget(context, operationId);
      const [state] = await this.limits.lockBuckets(context, [bucket], TOTP_FAILURE_WINDOW_SECONDS);
      if (state === undefined) {
        throw new AppError('ADMIN_SESSION_INVALID');
      }
      if (state.lockedRemainingSeconds > 0) {
        return { kind: 'limited', retryAfterSeconds: state.lockedRemainingSeconds };
      }
      const actor = await this.actor.lock(context, known, { user: 'write', factor: 'write' });
      const target =
        peek === undefined || peek.targetId === null ? undefined : await this.invitations.lockShared(context, peek.targetId);
      const operation = await this.operations.lock(context, operationId, known.userId);
      const nowMs = await freshClockMs(context);
      this.actor.assertLive(actor, nowMs);
      if (
        operation === undefined ||
        operation.status !== 'PENDING' ||
        nowMs >= operation.expiresAtMs ||
        operation.attemptCount >= OPERATION_ATTEMPT_LIMIT ||
        !operationBindingHolds(operation, actor) ||
        !operationTargetHolds(operation, target)
      ) {
        throw new AppError('ADMIN_STEP_UP_REQUIRED');
      }

      const secret = this.crypto.openTotpSecret(
        actor.factor.keyId,
        { userId: known.userId, factorId: actor.factor.factorId, factorVersion: actor.factor.version },
        actor.factor.envelope,
      );
      const step = matchTotp(secret, code, nowMs / 1000, actor.factor.lastAcceptedStep);
      if (step === undefined) {
        const after = await this.limits.recordFailure(context, {
          bucketKey: bucket.bucketKey,
          limit: TOTP_FAILURE_LIMIT,
          lockSeconds: FAILURE_LOCK_SECONDS,
        });
        const attempt = await this.operations.recordWrongAttempt(context, operation.operationId);
        await this.audit.append(context, {
          requestId: meta.requestId,
          actorType: ACTOR_TYPE_SYSTEM,
          actorId: known.userId,
          action: PROVISIONING_AUDIT_ACTIONS.operationVerifyDenied,
          resourceType: RESOURCE_OPERATION,
          resourceId: operation.operationId,
          outcome: 'DENIED',
          reasonCode: attempt.exhausted ? 'ATTEMPTS_EXHAUSTED' : 'TOTP_INVALID',
          metadata: { operation_id: operation.operationId, attempt_count: attempt.attemptCount },
        });
        return { kind: 'wrong', retryAfterSeconds: after.lockedRemainingSeconds };
      }

      await this.factors.advanceStep(context, { factorId: actor.factor.factorId, step });
      if (!(await this.operations.markVerified(context, operation.operationId))) {
        throw new AppError('ADMIN_STEP_UP_REQUIRED');
      }
      await this.audit.append(context, {
        requestId: meta.requestId,
        actorType: ACTOR_TYPE_SYSTEM,
        actorId: known.userId,
        action: PROVISIONING_AUDIT_ACTIONS.operationVerified,
        resourceType: RESOURCE_OPERATION,
        resourceId: operation.operationId,
        outcome: 'SUCCESS',
        metadata: { operation_id: operation.operationId },
      });
      return { kind: 'ok', operationId: operation.operationId, expiresAtMs: operation.expiresAtMs };
    });

    switch (outcome.kind) {
      case 'ok':
        return { operation_id: outcome.operationId, status: 'VERIFIED', expires_at: iso(outcome.expiresAtMs) };
      case 'limited':
        throw new AdminAuthRateLimitError(outcome.retryAfterSeconds);
      case 'wrong':
        if (outcome.retryAfterSeconds > 0) {
          throw new AdminAuthRateLimitError(outcome.retryAfterSeconds);
        }
        throw new AppError('ADMIN_TOTP_INVALID');
    }
  }

  async read(sessionToken: string | undefined, operationId: string): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context): Promise<JsonObject> => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const peek = await this.operations.peekTarget(context, operationId);
      const actor = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
      const target =
        peek === undefined || peek.targetId === null ? undefined : await this.invitations.lockShared(context, peek.targetId);
      const operation = await this.operations.lockShared(context, operationId, known.userId);
      const nowMs = await freshClockMs(context);
      this.actor.assertLive(actor, nowMs);
      if (operation === undefined) {
        throw new AppError('ADMIN_STEP_UP_REQUIRED');
      }
      const bindingOk = operationBindingHolds(operation, actor) && operationTargetHolds(operation, target);
      return operationView(operation, nowMs, bindingOk);
    });
  }
}

