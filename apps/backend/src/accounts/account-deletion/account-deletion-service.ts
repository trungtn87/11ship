import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, isClientLoginOrigin } from '../auth/account-origin';
import { AdminUserAccountParticipant } from '../auth/admin-user-account-participant';
import { PASSWORD_HASHER, PasswordHasher } from '../auth/password-hasher';
import { UserRepository, UserRow } from '../auth/user-repository';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, IdempotentOutcome } from '../../platform/idempotency/idempotency-executor';
import { parseIdempotencyKey } from '../../platform/idempotency/idempotency-key';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DriverBankRepository } from '../../orders-delivery/driver/driver-bank-repository';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { WithdrawalMoneyService } from '../../finance/wallet/withdrawal-money-service';
import { AccountActivityRegistry } from '../account-lifecycle/account-activity-registry';
import { AccountDeletionLimiter } from './account-deletion-limiter';
import { AccountDeletionInput } from './account-deletion-validation';

/** What the owner's confirmation turned into. PENDING = the running work is being finished first. */
export type AccountDeletionResult = 'DELETED' | 'LOCKED' | 'PENDING';

/** How a request ended: the account is gone, locked at the owner's request, or the stronger administrative lock it already had was kept. */
type FinalResult = 'DELETED' | 'LOCKED' | 'LOCK_KEPT';

/**
 * A deletion request is refused while the Shipper's wallet still holds money and no VERIFIED bank account exists to receive it: a lock would leave the money
 * without a way out. A zero balance, or a verified bank account, lets the request go on as before (a locked account can still withdraw everything, OD-31).
 */
export function mayRequestDeletion(balanceVnd: bigint, bankVerified: boolean): boolean {
  return balanceVnd <= 0n || bankVerified;
}

export const ACCOUNT_DELETE_SCOPE_TYPE = 'account_delete_phone';
export const ACCOUNT_DELETE_OPERATION_ID = 'account.delete.confirm.v1';
export const ACCOUNT_DELETE_REQUESTED_ACTION = 'account.delete.requested.v1';
export const ACCOUNT_DELETE_FINALIZED_ACTION = 'account.delete.finalized.v1';
export const RESOURCE_USER = 'user';

export interface AccountDeletionOutcome {
  readonly status: number;
  readonly payload: IdempotentOutcome['payload'];
  readonly replayed: boolean;
}

/**
 * The owner's own account deletion (P5-6a, Owner decision OD-26): POST /v1/account-deletion/confirm with the phone and the CURRENT password.
 *
 * Order of events (the same discipline as the client login):
 *  1. cheap refusals first: the Idempotency-Key shape;
 *  2. the SEPARATE quota (client address + phone), before any account is looked at;
 *  3. the credentials, OUTSIDE any transaction (Argon2): an unknown phone, an administration / fixture / other non-client account, a wrong
 *     password and an account locked for a violation or for security are ONE answer, INVALID_CREDENTIALS, after the same amount of hashing
 *     work. A wrong password never changes the account;
 *  4. the SAME IdempotencyExecutor, scope = a hash of the phone. A replay is answered from the stored acknowledgement only for an identical
 *     phone + password (the executor fingerprints both), so it still works after the account was deleted. A new execution takes the user row
 *     FOR UPDATE, RECHECKS the password hash and the account shape under that lock (anything that moved while Argon2 ran is the same answer
 *     as a wrong password), then decides:
 *  5. (Owner order 2026-11-23) the password path only LOCKS the account: DELETE_REQUEST, every session revoked, answer LOCKED. It never
 *     anonymizes; the erasure is started from the signed-in app with a one-time code (AccountErasureService) and carried out by the erasure job.
 *     A legacy pending flag is cleared by the lock.
 *
 * There is no cancel (OD-26) and no administrator step; the administration only reads the state and the audit trail.
 */
@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly limiter: AccountDeletionLimiter,
    private readonly executor: IdempotencyExecutor,
    private readonly users: UserRepository,
    private readonly accounts: AdminUserAccountParticipant,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(ACCOUNT_ORIGIN_POLICY) private readonly originPolicy: AccountOriginPolicy,
    private readonly drivers: DriverRepository,
    private readonly driverBanks: DriverBankRepository,
    private readonly money: WithdrawalMoneyService,
    private readonly activity: AccountActivityRegistry,
  ) {}

  async confirm(
    input: AccountDeletionInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
    clientIdentity: string,
  ): Promise<AccountDeletionOutcome> {
    parseIdempotencyKey(idempotencyKey);
    await this.limiter.reserve(clientIdentity, input.phoneNormalized);
    const verified = await this.#verifiedUser(input);
    const outcome = await this.executor.execute(
      {
        scopeType: ACCOUNT_DELETE_SCOPE_TYPE,
        scopeId: scopeIdOf(input.phoneNormalized),
        operationId: ACCOUNT_DELETE_OPERATION_ID,
        idempotencyKey,
        // Exactly the validated intent; the executor only HMAC-fingerprints it, the password is never stored or logged.
        logicalRequest: { phone_normalized: input.phoneNormalized, password: input.password },
        // The stored acknowledgement is only the word DELETED / LOCKED / PENDING, and it is returned only to a request whose phone and password
        // fingerprint equals the original one.
        replay: { kind: 'non-sensitive' },
      },
      (context) => this.#confirmNew(context, verified, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  /** Step 3: the account the credentials belong to, or undefined (the caller answers INVALID_CREDENTIALS after the key is claimed). */
  async #verifiedUser(input: AccountDeletionInput): Promise<UserRow | undefined> {
    const user = await this.transactions.withTransaction((context) => this.users.findByPhone(context, 'APP_USER', input.phoneNormalized));
    if (user === undefined || !isClientLoginOrigin(user.accountOrigin)) {
      // The same amount of hashing work as a real verification; the account's own hash is never verified.
      await this.hasher.verifyAgainstDummy(input.password);
      return undefined;
    }
    if (!(await this.hasher.verify(user.passwordHash, input.password))) {
      return undefined;
    }
    return this.originPolicy.allows(user) ? user : undefined;
  }

  async #confirmNew(context: TransactionContext, verified: UserRow | undefined, requestId: string) {
    if (verified === undefined) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    // 1. The ROOT user lock; everything that decides the request is read again under it.
    const locked = await this.users.lockById(context, verified.userId);
    if (locked === undefined || locked.passwordHash !== verified.passwordHash || !this.originPolicy.allows(locked)) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    const account = await this.accounts.lockOrdinary(context, locked.userId, 'write');
    if (account === undefined) {
      // Not an ordinary client account (administration, fixture ...): the same answer as an unknown phone.
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (account.status === 'DISABLED') {
      // Locked at the owner's own request: the request is already done. Locked for any other reason: not ours to undo or to purge.
      if (account.lockReason !== 'DELETE_REQUEST') {
        throw new AppError('INVALID_CREDENTIALS');
      }
      return this.#answer('LOCKED');
    }
    await this.#assertMoneyHasWayOut(context, account.userId);
    // A shop owner's wallets must be settled first: no balance, no arrears, no unsettled monthly fee, no withdrawal in progress (read under the shop and wallet locks).
    await this.activity.lockShopSources(context, account.userId);
    if ((await this.activity.shopWalletsOpen(context, account.userId)).open) {
      throw new AppError('SHOP_WALLET_NOT_SETTLED');
    }
    const state = await this.users.deleteRequestState(context, account.userId);
    if (state === undefined) {
      throw new TechnicalError('internal', 'Locked account could not be read');
    }
    // Owner order 2026-11-23: this path only LOCKS the account (every session revoked). Nothing is anonymized here: the erasure needs the one-time
    // code of the signed-in app (AccountErasureService) and is carried out by the erasure job. A legacy pending flag is cleared by the same change.
    const changed = await this.accounts.disable(context, account, account.version, 'DELETE_REQUEST', { clearDeleteRequest: state.requested });
    if (changed === undefined) {
      throw new TechnicalError('internal', 'Locked account could not be updated');
    }
    await this.#finalized(context, { requestId, userId: account.userId, version: changed.version, result: 'LOCKED', trigger: 'CONFIRM', relatedData: [], revokedSessions: changed.revokedSessions });
    return this.#answer('LOCKED');
  }

  /**
   * Refuses the request (nothing is locked) while a Shipper's wallet still holds money and no verified bank account can receive it.
   * The balance and the bank account are read only UNDER the locks, in the order of ADR-004 (the Shipper's driver row, then the wallet row, both FOR UPDATE,
   * held to COMMIT, after the user and account locks above). A top-up posting that already committed is seen here; one still running waits on the same
   * driver/wallet locks, so the balance cannot change between this read and the disable below.
   */
  async #assertMoneyHasWayOut(context: TransactionContext, userId: string): Promise<void> {
    const driver = await this.drivers.lockByUserId(context, userId);
    if (driver === undefined) {
      return;
    }
    const wallet = await this.money.lockWalletOfDriver(context, driver.driverId);
    const bank = await this.driverBanks.find(context, driver.driverId);
    if (!mayRequestDeletion(wallet?.balanceVnd ?? 0n, bank?.verificationState === 'VERIFIED')) {
      throw new AppError('ACCOUNT_DELETE_BALANCE_REMAINS');
    }
  }

  #answer(result: AccountDeletionResult) {
    return { status: 200, replayGuard: { kind: 'account_delete' }, payload: { result } };
  }

  /** The audit entry and the outbox event of a deletion that reached its end (DELETED or LOCKED), written by the confirmation and by the sweeper alike. */
  async recordFinalized(
    context: TransactionContext,
    entry: { requestId?: string; userId: string; version: number; result: FinalResult; trigger: 'CONFIRM' | 'SWEEPER'; relatedData: readonly string[]; revokedSessions: number; lockReason?: string },
  ): Promise<void> {
    await this.#finalized(context, { ...entry, requestId: entry.requestId ?? randomUUID() });
  }

  async #finalized(
    context: TransactionContext,
    entry: { requestId: string; userId: string; version: number; result: FinalResult; trigger: 'CONFIRM' | 'SWEEPER'; relatedData: readonly string[]; revokedSessions: number; lockReason?: string },
  ): Promise<void> {
    await this.audit.append(context, {
      requestId: entry.requestId,
      actorType: entry.trigger === 'CONFIRM' ? 'USER' : 'SYSTEM',
      actorId: entry.trigger === 'CONFIRM' ? entry.userId : null,
      action: ACCOUNT_DELETE_FINALIZED_ACTION,
      resourceType: RESOURCE_USER,
      resourceId: entry.userId,
      resourceVersion: entry.version,
      outcome: 'SUCCESS',
      metadata: {
        target_user_id: entry.userId,
        result: entry.result,
        trigger: entry.trigger,
        version: entry.version,
        revoked_sessions: entry.revokedSessions,
        related_data: [...entry.relatedData],
        ...(entry.result === 'LOCKED' ? { lock_reason: 'DELETE_REQUEST' } : {}),
        ...(entry.result === 'LOCK_KEPT' ? { lock_reason: entry.lockReason ?? null, deletion: 'REQUEST_SETTLED_BY_KEPT_LOCK' } : {}),
      },
    });
    if (entry.result === 'LOCK_KEPT') {
      // The status did not change (an administrator locked it earlier and that event was published then): nothing more to publish.
      return;
    }
    await this.outbox.append(context, {
      eventType: entry.result === 'DELETED' ? 'user.account.deleted.v1' : 'user.account.locked.v1',
      eventSchemaVersion: 1,
      resourceType: RESOURCE_USER,
      resourceId: entry.userId,
      resourceVersion: entry.version,
      payload: entry.result === 'DELETED' ? { user_id: entry.userId } : { user_id: entry.userId, account_status: 'DISABLED', version: entry.version },
    });
  }
}

/** A stable server-side scope id derived from the normalized phone (never random per request, never client supplied). */
export function scopeIdOf(phoneNormalized: string): string {
  return createHash('sha256').update(`account.delete.confirm.phone.v1\u0000${phoneNormalized}`, 'utf8').digest('hex');
}
