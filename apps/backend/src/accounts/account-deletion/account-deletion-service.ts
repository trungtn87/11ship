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

export type AccountDeletionResult = 'DELETED' | 'LOCKED' | 'PENDING';

type FinalResult = 'DELETED' | 'LOCKED' | 'LOCK_KEPT';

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
        logicalRequest: { phone_normalized: input.phoneNormalized, password: input.password },
        replay: { kind: 'non-sensitive' },
      },
      (context) => this.#confirmNew(context, verified, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  async #verifiedUser(input: AccountDeletionInput): Promise<UserRow | undefined> {
    const user = await this.transactions.withTransaction((context) => this.users.findByPhone(context, 'APP_USER', input.phoneNormalized));
    if (user === undefined || !isClientLoginOrigin(user.accountOrigin)) {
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
    const locked = await this.users.lockById(context, verified.userId);
    if (locked === undefined || locked.passwordHash !== verified.passwordHash || !this.originPolicy.allows(locked)) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    const account = await this.accounts.lockOrdinary(context, locked.userId, 'write');
    if (account === undefined) {
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (account.status === 'DISABLED') {
      if (account.lockReason !== 'DELETE_REQUEST') {
        throw new AppError('INVALID_CREDENTIALS');
      }
      return this.#answer('LOCKED');
    }
    await this.#assertMoneyHasWayOut(context, account.userId);
    await this.activity.lockShopSources(context, account.userId);
    if ((await this.activity.shopWalletsOpen(context, account.userId)).open) {
      throw new AppError('SHOP_WALLET_NOT_SETTLED');
    }
    const state = await this.users.deleteRequestState(context, account.userId);
    if (state === undefined) {
      throw new TechnicalError('internal', 'Locked account could not be read');
    }
    const changed = await this.accounts.disable(context, account, account.version, 'DELETE_REQUEST', { clearDeleteRequest: state.requested });
    if (changed === undefined) {
      throw new TechnicalError('internal', 'Locked account could not be updated');
    }
    await this.#finalized(context, { requestId, userId: account.userId, version: changed.version, result: 'LOCKED', trigger: 'CONFIRM', relatedData: [], revokedSessions: changed.revokedSessions });
    return this.#answer('LOCKED');
  }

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

export function scopeIdOf(phoneNormalized: string): string {
  return createHash('sha256').update(`account.delete.confirm.phone.v1\u0000${phoneNormalized}`, 'utf8').digest('hex');
}
