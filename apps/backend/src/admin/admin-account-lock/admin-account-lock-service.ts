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
const RESTORED_AUDIT_ACTION = 'account.delete_request.restored.v1';
const RESTORED_EVENT_TYPE = 'user.account.delete_request_restored.v1';

interface Authorized {
  readonly actorId: string;
  readonly role: AdminRole;
  readonly target: OrdinaryAccount;
}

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
          throw new AppError('USER_ACCOUNT_ANONYMIZED');
        }
        const wanted = kind === 'lock' ? 'DISABLED' : 'ACTIVE';
        if (auth.target.status === wanted) {
          throw new AppError('USER_ACCOUNT_ALREADY_IN_STATE');
        }
        let revokedSessions = 0;
        let changed: { version: number; changedAtMs: number } | undefined;
        if (kind === 'lock') {
          await this.#assertNoActiveWork(context, userId);
          const disabled = await this.accounts.disable(context, auth.target, body.expectedVersion, body.lockReason);
          changed = disabled;
          revokedSessions = disabled?.revokedSessions ?? 0;
        } else {
          changed = await this.accounts.enable(context, auth.target, body.expectedVersion);
        }
        if (changed === undefined) {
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

  async #delete(
    context: TransactionContext,
    auth: Authorized,
    userId: string,
    body: LockBody,
    meta: { requestId: string },
  ): Promise<{ status: number; replayGuard: JsonObject; payload: JsonObject }> {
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
    await this.activity.lockWorkSources(context, userId);
    if ((await this.activity.activeWork(context, userId)).length > 0) {
      throw new AppError('USER_ACCOUNT_HAS_ACTIVE_WORK');
    }
  }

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
      await this.#authorizeActor(context, known);
      return true;
    }
    await this.#authorize(context, known, userId, 'read');
    return true;
  }
}

