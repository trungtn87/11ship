import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AdminRole } from '../admin-auth/admin-auth-constants';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { AdminAccountReadRepository, PermissionRow } from '../admin-accounts/admin-account-read-repository';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { AccountActivityRegistry } from '../../accounts/account-lifecycle/account-activity-registry';
import { AdminUserAccountParticipant, OrdinaryAccount } from '../../accounts/auth/admin-user-account-participant';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { lockEligibility } from './admin-account-lock-policy';
import { LockBody } from './admin-account-lock-validation';

export type LockKind = 'lock' | 'unlock' | 'delete';

const OPERATION_IDS: Readonly<Record<LockKind, string>> = { lock: 'admin.user.lock.v1', unlock: 'admin.user.unlock.v1', delete: 'admin.user.delete.v1' };
const AUDIT_ACTIONS: Readonly<Record<LockKind, string>> = { lock: 'admin.user.lock.v1', unlock: 'admin.user.unlock.v1', delete: 'admin.user.delete.v1' };
const EVENT_TYPES: Readonly<Record<LockKind, string>> = { lock: 'user.account.locked.v1', unlock: 'user.account.unlocked.v1', delete: 'user.account.deleted.v1' };
const RESOURCE_USER = 'user';
/** An administrator restored an account the owner's own deletion request had locked (Owner decision 2026-11-08). */
const RESTORED_AUDIT_ACTION = 'account.delete_request.restored.v1';
const RESTORED_EVENT_TYPE = 'user.account.delete_request_restored.v1';

interface Authorized {
  readonly actorId: string;
  readonly role: AdminRole;
  readonly target: OrdinaryAccount;
}

/**
 * Lock / unlock / delete of an ordinary USER account by SYSTEM or a covered ADMIN (M01-ADMIN, D15; delete and lock reasons: Owner
 * decision 2026-10-14). One transaction opened by the
 * idempotency executor: idempotency record -> actor user S -> membership S -> factor S -> session S -> target user X ->
 * target roles -> database clock -> permissions and gate -> version/state -> users UPDATE (+ every unrevoked session of the
 * target revoked, in session_id order) -> audit -> outbox -> the executor's record -> COMMIT. Any refusal rolls everything back.
 *
 * A replay is answered from the stored acknowledgement only after the CURRENT actor, session, permissions, target shape and
 * full role set were checked again under locks (the sensitive replay hook); it never re-runs the version check, the update,
 * the revocation, the audit or the outbox.
 */
@Injectable()
export class AdminAccountLockService {
  readonly #gateOpen: boolean;

  constructor(
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly permissions: AdminAccountReadRepository,
    private readonly accounts: AdminUserAccountParticipant,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly activity: AccountActivityRegistry,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#gateOpen = appConfig.adminUserAccountMutations?.enabled === true;
  }

  async change(
    kind: LockKind,
    sessionToken: string | undefined,
    csrfHeader: unknown,
    userId: string,
    body: LockBody,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
  ): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrfHeader });
    return this.executor.execute(
      {
        scopeType: PROVISIONING_SCOPE_TYPE,
        scopeId: known.userId,
        operationId: OPERATION_IDS[kind],
        idempotencyKey,
        // Everything that decides the effect; the reason is only fingerprinted by the executor, never stored in the record.
        logicalRequest: { user_id: userId, expected_version: body.expectedVersion, reason: body.reason, lock_reason: kind === 'lock' ? body.lockReason : null },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, known, kind) },
      },
      async (context) => {
        const auth = await this.#authorize(context, known, userId, 'write');
        if (auth.target.version !== body.expectedVersion) {
          throw new AppError('USER_ACCOUNT_VERSION_CONFLICT');
        }
        if (kind === 'delete') {
          return this.#delete(context, auth, userId, body, meta);
        }
        if (kind === 'unlock' && auth.target.anonymized) {
          // Owner decision 2026-11-22: the anonymized tombstone is never reactivated by an administrator (the database refuses it too).
          throw new AppError('USER_ACCOUNT_ANONYMIZED');
        }
        const wanted = kind === 'lock' ? 'DISABLED' : 'ACTIVE';
        if (auth.target.status === wanted) {
          throw new AppError('USER_ACCOUNT_ALREADY_IN_STATE');
        }
        let revokedSessions = 0;
        let changed: { version: number; changedAtMs: number } | undefined;
        if (kind === 'lock') {
          // Orders or deliveries still being processed block the lock; finished and cancelled ones never do.
          await this.#assertNoActiveWork(context, userId);
          const disabled = await this.accounts.disable(context, auth.target, body.expectedVersion, body.lockReason);
          changed = disabled;
          revokedSessions = disabled?.revokedSessions ?? 0;
        } else {
          changed = await this.accounts.enable(context, auth.target, body.expectedVersion);
        }
        if (changed === undefined) {
          // The row is locked FOR UPDATE and was read in this transaction, so this cannot be a race: refuse rather than guess.
          throw new TechnicalError('internal', 'Locked account could not be updated');
        }
        await this.audit.append(context, {
          requestId: meta.requestId,
          actorType: auth.role,
          actorId: auth.actorId,
          action: AUDIT_ACTIONS[kind],
          resourceType: RESOURCE_USER,
          resourceId: userId,
          resourceVersion: changed.version,
          outcome: 'SUCCESS',
          metadata: {
            target_user_id: userId,
            from_status: auth.target.status,
            to_status: wanted,
            version: changed.version,
            reason: body.reason,
            ...(kind === 'lock' ? { revoked_sessions: revokedSessions, lock_reason: body.lockReason } : { previous_lock_reason: auth.target.lockReason ?? null }),
          },
        });
        if (auth.target.deleteRequested) {
          // The owner's deletion request survives this change (OD-26: no cancel): a lock keeps it pending, an unlock puts the account back to
          // "deletion pending" (new work refused, the request finished by the sweeper). Recorded so the administration can see it.
          await this.audit.append(context, {
            requestId: meta.requestId,
            actorType: auth.role,
            actorId: auth.actorId,
            action: kind === 'lock' ? 'account.lock.on_delete_request.v1' : 'account.unlock.on_delete_request.v1',
            resourceType: RESOURCE_USER,
            resourceId: userId,
            resourceVersion: changed.version,
            outcome: 'SUCCESS',
            metadata: { target_user_id: userId, version: changed.version, delete_request_kept: true },
          });
        }
        if (kind === 'unlock' && auth.target.lockReason === 'DELETE_REQUEST') {
          // Owner decision 2026-11-08: unlocking an account the owner's own deletion request locked is a valid RESTORATION (OD-26: it is not a cancel,
          // the request had already ended with that lock) and is audited on its own. Written in this same transaction, so the executor's replay of a
          // retried key never writes it twice. No phone number, no password; the administrator's reason is the one the unlock already records.
          await this.audit.append(context, {
            requestId: meta.requestId,
            actorType: auth.role,
            actorId: auth.actorId,
            action: RESTORED_AUDIT_ACTION,
            resourceType: RESOURCE_USER,
            resourceId: userId,
            resourceVersion: changed.version,
            outcome: 'SUCCESS',
            metadata: { target_user_id: userId, version: changed.version, reason: body.reason, previous_lock_reason: 'DELETE_REQUEST' },
          });
          await this.outbox.append(context, {
            eventType: RESTORED_EVENT_TYPE,
            eventSchemaVersion: 1,
            resourceType: RESOURCE_USER,
            resourceId: userId,
            resourceVersion: changed.version,
            payload: { user_id: userId, version: changed.version },
          });
        }
        await this.outbox.append(context, {
          eventType: EVENT_TYPES[kind],
          eventSchemaVersion: 1,
          resourceType: RESOURCE_USER,
          resourceId: userId,
          resourceVersion: changed.version,
          payload: { user_id: userId, account_status: wanted, version: changed.version },
        });
        return {
          status: 200,
          replayGuard: { actor_user_id: auth.actorId, user_id: userId, kind },
          payload: {
            command_id: randomUUID(),
            user_id: userId,
            account_status: wanted,
            lock_reason: kind === 'lock' ? body.lockReason : null,
            version: changed.version,
            changed_at: new Date(changed.changedAtMs).toISOString(),
          },
        };
      },
    );
  }

  /**
   * Delete (Owner order 2026-11-23): the administration LOCKS the account (DELETE_REQUEST, every session revoked) and never anonymizes it. Anything
   * still in progress (orders, deliveries, a wallet balance or a held amount) refuses the command (USER_ACCOUNT_HAS_ACTIVE_WORK). An account that is
   * already locked is reported as already in that state. An administration account never gets here. The effect is `result`: LOCKED.
   */
  async #delete(
    context: TransactionContext,
    auth: Authorized,
    userId: string,
    body: LockBody,
    meta: { requestId: string },
  ): Promise<{ status: number; replayGuard: JsonObject; payload: JsonObject }> {
    // Owner order 2026-11-23: the administration only LOCKS (DELETE_REQUEST, every session revoked). It never anonymizes: the erasure is started by
    // the account's own signed-in app with a one-time code and carried out by the erasure job.
    if (auth.target.status === 'DISABLED') {
      throw new AppError('USER_ACCOUNT_ALREADY_IN_STATE');
    }
    await this.#assertNoActiveWork(context, userId);
    const changed = await this.accounts.disable(context, auth.target, auth.target.version, 'DELETE_REQUEST');
    if (changed === undefined) {
      throw new AppError('USER_ACCOUNT_VERSION_CONFLICT');
    }
    await this.audit.append(context, {
      requestId: meta.requestId,
      actorType: auth.role,
      actorId: auth.actorId,
      action: AUDIT_ACTIONS.delete,
      resourceType: RESOURCE_USER,
      resourceId: userId,
      resourceVersion: changed.version,
      outcome: 'SUCCESS',
      metadata: { target_user_id: userId, result: 'LOCKED', from_status: auth.target.status, reason: body.reason, lock_reason: 'DELETE_REQUEST' },
    });
    await this.outbox.append(context, {
      eventType: EVENT_TYPES.lock,
      eventSchemaVersion: 1,
      resourceType: RESOURCE_USER,
      resourceId: userId,
      resourceVersion: changed.version,
      payload: { user_id: userId, account_status: 'DISABLED', version: changed.version },
    });
    return {
      status: 200,
      replayGuard: { actor_user_id: auth.actorId, user_id: userId, kind: 'delete' },
      payload: { command_id: randomUUID(), user_id: userId, result: 'LOCKED', related_data: [] },
    };
  }

  async #assertNoActiveWork(context: TransactionContext, userId: string): Promise<void> {
    // The shops and wallet of the account are locked before anything is read, so no order or money can slip in before the status changes.
    await this.activity.lockWorkSources(context, userId);
    if ((await this.activity.activeWork(context, userId)).length > 0) {
      throw new AppError('USER_ACCOUNT_HAS_ACTIVE_WORK');
    }
  }

  /**
   * The shared authorization, under locks, in the module order. `mode` is the target lock: FOR UPDATE for the command, FOR
   * SHARE for the read-only replay check. The clock is read after the last lock; the permissions are read after the actor's
   * membership lock; nothing here trusts a projection of roles or a value from the client.
   */
  /** The actor part alone (locks, clock, session, an ADMIN that can view something and lock something): for a replay of a delete. */
  async #authorizeActor(context: TransactionContext, known: SessionLookup): Promise<void> {
    const actor = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const role = actor.checked.membership.adminRole;
    const rows: readonly PermissionRow[] = role === 'ADMIN' ? await this.permissions.permissions(context, known.userId) : [];
    const nowMs = await freshClockMs(context);
    this.actor.assertSessionLive(actor, nowMs);
    if (role === 'ADMIN' && !rows.some((row) => row.canView && row.canLock)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    if (!this.#gateOpen) {
      throw new AppError('USER_ACCOUNT_IMPACT_REVIEW_REQUIRED');
    }
  }

  async #authorize(context: TransactionContext, known: SessionLookup, userId: string, mode: 'write' | 'read'): Promise<Authorized> {
    const actor = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const target = await this.accounts.lockOrdinary(context, userId, mode);
    const role = actor.checked.membership.adminRole;
    const rows: readonly PermissionRow[] = role === 'ADMIN' ? await this.permissions.permissions(context, known.userId) : [];
    const nowMs = await freshClockMs(context);
    this.actor.assertSessionLive(actor, nowMs);
    if (role === 'ADMIN' && !rows.some((row) => row.canView)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    if (target === undefined) {
      throw new AppError('USER_NOT_AVAILABLE');
    }
    const eligibility = lockEligibility({ role, permissions: rows }, target.roles);
    if (eligibility === 'NOT_AVAILABLE') {
      throw new AppError('USER_NOT_AVAILABLE');
    }
    if (eligibility === 'FORBIDDEN') {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    if (!this.#gateOpen) {
      throw new AppError('USER_ACCOUNT_IMPACT_REVIEW_REQUIRED');
    }
    return { actorId: known.userId, role, target };
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, known: SessionLookup, kind: LockKind): Promise<true> {
    const userId = guard.user_id;
    if (guard.actor_user_id !== known.userId || guard.kind !== kind || !isCanonicalUuid(userId)) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    if (kind === 'delete') {
      // The account may no longer exist (deleted for good): the replay only needs the CURRENT actor, session and right to lock.
      await this.#authorizeActor(context, known);
      return true;
    }
    await this.#authorize(context, known, userId, 'read');
    return true;
  }
}

