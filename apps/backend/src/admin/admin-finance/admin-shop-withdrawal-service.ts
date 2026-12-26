import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import {
  FinancePermissionKey,
  FINANCE_PERMISSION_READ,
  FINANCE_PERMISSION_WITHDRAWAL_CONFIRM,
  FINANCE_PERMISSION_WITHDRAWAL_PROCESS,
  FINANCE_PERMISSION_WITHDRAWAL_RECONCILE,
} from '../../finance/finance-access/finance-access-constants';
import { FinanceAccessParticipant } from '../../finance/finance-access/finance-access-participant';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { maskAccountNumber, maskName, maskPhone } from '../../finance/wallet/finance-masking';
import { SystemBankAccountRepository } from '../../finance/wallet/system-bank-account-repository';
import { ShopBankRepository, ShopBankRow } from '../../finance/shop-wallet/shop-bank-repository';
import { ShopWalletRepository } from '../../finance/shop-wallet/shop-wallet-repository';
import { ShopWalletService } from '../../finance/shop-wallet/shop-wallet-service';
import { ShopWithdrawalEventKind, ShopWithdrawalRepository, ShopWithdrawalRow } from '../../finance/shop-wallet/shop-withdrawal-repository';
import { shopRequestCodeOf } from '../../finance/shop-wallet/shop-withdrawal-service';
import { encodeCursor } from '../../finance/wallet-topup/topup-request-validation';
import { safeJsonNumber } from '../../finance/driver-wallet/driver-wallet-validation';
import { AdminWithdrawalListQuery, CorrectionBody, MarkPaidBody, OutgoingEvidence, ReconcileBody, ReportBody, VersionBody } from './admin-withdrawal-validation';

type Command = 'start' | 'paid' | 'report' | 'reconcile' | 'correct' | 'bank_verify' | 'bank_reject';
const OPERATION: Readonly<Record<Command, string>> = {
  start: 'admin.shop_withdrawal.start_processing.v1',
  paid: 'admin.shop_withdrawal.mark_paid.v1',
  report: 'admin.shop_withdrawal.report_reconciliation.v1',
  reconcile: 'admin.shop_withdrawal.reconcile.v1',
  correct: 'admin.shop_withdrawal.correct_evidence.v1',
  bank_verify: 'admin.shop_bank.verify.v1',
  bank_reject: 'admin.shop_bank.reject.v1',
};
const RESOURCE = 'shop_wallet_withdrawal';
const BANK_RESOURCE = 'shop_bank_account';
const EVENT_CHANGED = 'shop.wallet.withdrawal.changed.v1';
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const BANK_QUEUE_LIMIT = 50;
const iso = (ms: number): string => new Date(ms).toISOString();

interface Rights {
  readonly read: boolean;
  readonly process: boolean;
  readonly confirm: boolean;
  readonly reconcile: boolean;
}

@Injectable()
export class AdminShopWithdrawalService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly access: FinanceAccessParticipant,
    private readonly shops: ShopRepository,
    private readonly withdrawals: ShopWithdrawalRepository,
    private readonly banks: ShopBankRepository,
    private readonly walletRows: ShopWalletRepository,
    private readonly wallets: ShopWalletService,
    private readonly accounts: SystemBankAccountRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async list(sessionToken: string | undefined, query: AdminWithdrawalListQuery): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known, FINANCE_PERMISSION_READ);
      const rows = await this.withdrawals.listForAdmin(context, { state: query.state, limit: query.limit + 1, after: query.after });
      const page = rows.slice(0, query.limit);
      const identities = await this.shops.identitiesOf(context, page.map((row) => row.shopId));
      const last = page[page.length - 1];
      return { items: page.map((row) => summary(row, identities.get(row.shopId))), next_cursor: rows.length > query.limit && last !== undefined ? encodeCursor(last.createdAtMs, last.withdrawalId) : null };
    });
  }

  async detail(sessionToken: string | undefined, withdrawalId: string): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      const { locked } = await this.#authorize(context, known, FINANCE_PERMISSION_READ);
      return this.#detailView(context, locked, withdrawalId);
    });
  }

  async unverifiedBanks(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known, FINANCE_PERMISSION_READ);
      const rows = await this.banks.listUnverified(context, BANK_QUEUE_LIMIT);
      const identities = await this.shops.identitiesOf(context, rows.map((row) => row.shopId));
      return { items: rows.map((row) => bankSummary(row, identities.get(row.shopId))) };
    });
  }

  startProcessing(sessionToken: string | undefined, csrf: unknown, withdrawalId: string, body: VersionBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    return this.#command('start', sessionToken, csrf, withdrawalId, { withdrawal_id: withdrawalId, expected_version: body.expectedVersion }, key, meta, [FINANCE_PERMISSION_WITHDRAWAL_PROCESS], async (ctx) => {
      if (ctx.current.state !== 'PENDING') {
        throw new AppError('WITHDRAWAL_STATE_CONFLICT');
      }
      this.#expectVersion(ctx.current, body.expectedVersion);
      if (!(await this.withdrawals.bankSnapshotIsCurrent(ctx.context, ctx.current.withdrawalId))) {
        throw new AppError('BANK_SNAPSHOT_STALE');
      }
      const after = await this.withdrawals.startProcessing(ctx.context, ctx.current.withdrawalId, body.expectedVersion, ctx.locked.known.userId, randomUUID());
      return { after: this.#changed(after), event: { kind: 'PROCESSING_STARTED', from: 'PENDING', reason: null }, detail: {} };
    });
  }

  markPaid(sessionToken: string | undefined, csrf: unknown, withdrawalId: string, body: MarkPaidBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const e = body.evidence;
    const logical = { withdrawal_id: withdrawalId, expected_version: body.expectedVersion, destination_checked: true, ...evidenceJson(e) };
    return this.#command('paid', sessionToken, csrf, withdrawalId, logical, key, meta, [FINANCE_PERMISSION_WITHDRAWAL_CONFIRM], async (ctx) => {
      if (ctx.current.state !== 'PROCESSING') {
        throw new AppError('WITHDRAWAL_STATE_CONFLICT');
      }
      this.#expectVersion(ctx.current, body.expectedVersion);
      if (ctx.current.processingOwnerUserId !== ctx.locked.known.userId) {
        throw new AppError('WITHDRAWAL_NOT_OWNER');
      }
      this.#assertNotFuture(e, ctx.nowMs);
      if (BigInt(e.actualAmountVnd) !== ctx.current.amountVnd) {
        throw new AppError('WITHDRAWAL_EVIDENCE_MISMATCH');
      }
      const payoutId = await this.#recordPayout(ctx.context, ctx.current, e);
      const after = await this.withdrawals.markPaid(ctx.context, ctx.current.withdrawalId, 'PROCESSING', body.expectedVersion, ctx.locked.known.userId, payoutId, e.paidAtIso);
      return { after: this.#changed(after), event: { kind: 'PAID', from: 'PROCESSING', reason: null }, detail: { amount_vnd: safeJsonNumber(ctx.current.amountVnd) } };
    });
  }

  reportReconciliation(sessionToken: string | undefined, csrf: unknown, withdrawalId: string, body: ReportBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const logical = { withdrawal_id: withdrawalId, expected_version: body.expectedVersion, reason_code: body.reason, evidence: body.evidence === undefined ? null : evidenceJson(body.evidence) };
    return this.#command('report', sessionToken, csrf, withdrawalId, logical, key, meta, [FINANCE_PERMISSION_WITHDRAWAL_PROCESS, FINANCE_PERMISSION_WITHDRAWAL_RECONCILE], async (ctx) => {
      if (ctx.current.state !== 'PROCESSING') {
        throw new AppError('WITHDRAWAL_STATE_CONFLICT');
      }
      this.#expectVersion(ctx.current, body.expectedVersion);
      const mayAsOwner = ctx.rights.process && ctx.current.processingOwnerUserId === ctx.locked.known.userId;
      if (!mayAsOwner && !ctx.rights.reconcile) {
        throw new AppError('ADMIN_FORBIDDEN');
      }
      let payoutId: string | null = null;
      if (body.evidence !== undefined) {
        this.#assertNotFuture(body.evidence, ctx.nowMs);
        if (body.reason !== 'AMOUNT_MISMATCH' && BigInt(body.evidence.actualAmountVnd) !== ctx.current.amountVnd) {
          throw new AppError('WITHDRAWAL_EVIDENCE_MISMATCH');
        }
        payoutId = await this.#recordPayout(ctx.context, ctx.current, body.evidence);
      }
      const after = await this.withdrawals.reportReconciliation(ctx.context, ctx.current.withdrawalId, body.expectedVersion, body.reason, ctx.locked.known.userId, payoutId);
      return { after: this.#changed(after), event: { kind: 'RECONCILIATION_REPORTED', from: 'PROCESSING', reason: body.reason }, detail: { reason_code: body.reason } };
    });
  }

  reconcile(sessionToken: string | undefined, csrf: unknown, withdrawalId: string, body: ReconcileBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const logical = { withdrawal_id: withdrawalId, expected_version: body.expectedVersion, outcome: body.outcome, reason_code: body.reasonCode, evidence: body.evidence === undefined ? null : evidenceJson(body.evidence) };
    return this.#command('reconcile', sessionToken, csrf, withdrawalId, logical, key, meta, [FINANCE_PERMISSION_WITHDRAWAL_RECONCILE], async (ctx): Promise<Applied> => {
      if (ctx.current.state !== 'RECONCILIATION') {
        throw new AppError('WITHDRAWAL_STATE_CONFLICT');
      }
      this.#expectVersion(ctx.current, body.expectedVersion);
      if (body.outcome === 'UNKNOWN') {
        const after = await this.withdrawals.touchReconciliation(ctx.context, ctx.current.withdrawalId, body.expectedVersion);
        return { after: this.#changed(after), event: { kind: 'RECONCILIATION_UNKNOWN', from: 'RECONCILIATION', reason: body.reasonCode }, detail: { outcome: 'UNKNOWN' } };
      }
      if (body.outcome === 'CONFIRMED_NOT_SENT_FINAL') {
        if (ctx.current.bankRecordId !== null || (await this.withdrawals.hasPayout(ctx.context, ctx.current.withdrawalId))) {
          throw new AppError('WITHDRAWAL_STATE_CONFLICT');
        }
        this.wallets.assertCreditFits(ctx.wallet, ctx.current.amountVnd);
        const settled = await this.wallets.settleLocked(ctx.context, ctx.wallet);
        await this.wallets.postWithdrawalEntry(ctx.context, settled, { kind: 'WITHDRAW_REFUND', withdrawalId: ctx.current.withdrawalId, amountVnd: ctx.current.amountVnd });
        const after = await this.withdrawals.resolveNotSent(ctx.context, ctx.current.withdrawalId, body.expectedVersion, ctx.locked.known.userId);
        return { after: this.#changed(after), event: { kind: 'RECONCILED_NOT_SENT', from: 'RECONCILIATION', reason: body.reasonCode }, detail: { outcome: 'CONFIRMED_NOT_SENT_FINAL', amount_vnd: safeJsonNumber(ctx.current.amountVnd) } };
      }
      let payoutId = ctx.current.bankRecordId;
      let paidAtIso: string;
      if (payoutId !== null) {
        const existing = await this.withdrawals.findPayout(ctx.context, payoutId);
        if (existing === undefined) {
          throw new TechnicalError('internal', 'The attached payout vanished');
        }
        if (existing.amountVnd !== ctx.current.amountVnd) {
          throw new AppError('WITHDRAWAL_EVIDENCE_MISMATCH');
        }
        if (body.evidence !== undefined) {
          throw new AppError('ADMIN_INPUT_INVALID');
        }
        paidAtIso = iso(existing.occurredAtMs);
      } else {
        if (body.evidence === undefined) {
          throw new AppError('ADMIN_INPUT_INVALID');
        }
        this.#assertNotFuture(body.evidence, ctx.nowMs);
        if (BigInt(body.evidence.actualAmountVnd) !== ctx.current.amountVnd) {
          throw new AppError('WITHDRAWAL_EVIDENCE_MISMATCH');
        }
        paidAtIso = body.evidence.paidAtIso;
        payoutId = await this.#recordPayout(ctx.context, ctx.current, body.evidence);
      }
      const after = await this.withdrawals.markPaid(ctx.context, ctx.current.withdrawalId, 'RECONCILIATION', body.expectedVersion, ctx.locked.known.userId, payoutId, paidAtIso);
      return { after: this.#changed(after), event: { kind: 'RECONCILED_PAID', from: 'RECONCILIATION', reason: body.reasonCode }, detail: { outcome: 'CONFIRMED_PAID', amount_vnd: safeJsonNumber(ctx.current.amountVnd) } };
    });
  }

  correctEvidence(sessionToken: string | undefined, csrf: unknown, withdrawalId: string, body: CorrectionBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const logical = {
      withdrawal_id: withdrawalId,
      expected_version: body.expectedVersion,
      mode: body.mode,
      reason_code: body.reasonCode,
      evidence: body.evidence === undefined ? null : evidenceJson(body.evidence),
    };
    return this.#command('correct', sessionToken, csrf, withdrawalId, logical, key, meta, [FINANCE_PERMISSION_WITHDRAWAL_RECONCILE], async (ctx): Promise<Applied> => {
      const voidedPayoutId = ctx.current.bankRecordId;
      if (ctx.current.state !== 'RECONCILIATION' || voidedPayoutId === null) {
        throw new AppError('WITHDRAWAL_STATE_CONFLICT');
      }
      this.#expectVersion(ctx.current, body.expectedVersion);
      if (body.mode === 'REPLACE_EVIDENCE') {
        if (body.evidence === undefined) {
          throw new AppError('ADMIN_INPUT_INVALID');
        }
        this.#assertNotFuture(body.evidence, ctx.nowMs);
        if (BigInt(body.evidence.actualAmountVnd) !== ctx.current.amountVnd) {
          throw new AppError('WITHDRAWAL_EVIDENCE_MISMATCH');
        }
      }
      const detached = this.#changed(
        await this.withdrawals.voidPayout(ctx.context, {
          voidId: randomUUID(),
          withdrawalId: ctx.current.withdrawalId,
          payoutId: voidedPayoutId,
          reasonCode: body.reasonCode,
          actorUserId: ctx.locked.known.userId,
          expectedVersion: body.expectedVersion,
        }),
      );
      await this.withdrawals.insertEvent(ctx.context, {
        eventId: randomUUID(),
        withdrawalId: detached.withdrawalId,
        kind: 'EVIDENCE_VOIDED',
        fromState: 'RECONCILIATION',
        toState: 'RECONCILIATION',
        actorUserId: ctx.locked.known.userId,
        reasonCode: body.reasonCode,
        version: detached.version,
      });
      if (body.mode === 'MONEY_RETURNED') {
        this.wallets.assertCreditFits(ctx.wallet, ctx.current.amountVnd);
        const settled = await this.wallets.settleLocked(ctx.context, ctx.wallet);
        await this.wallets.postWithdrawalEntry(ctx.context, settled, { kind: 'WITHDRAW_REFUND', withdrawalId: ctx.current.withdrawalId, amountVnd: ctx.current.amountVnd });
        const after = await this.withdrawals.resolveNotSent(ctx.context, detached.withdrawalId, detached.version, ctx.locked.known.userId);
        return { after: this.#changed(after), event: { kind: 'RECONCILED_NOT_SENT', from: 'RECONCILIATION', reason: body.reasonCode }, detail: { mode: body.mode, voided_payout_id: voidedPayoutId, amount_vnd: safeJsonNumber(ctx.current.amountVnd) } };
      }
      const evidence = body.evidence as OutgoingEvidence;
      const payoutId = await this.#recordPayout(ctx.context, detached, evidence);
      const after = await this.withdrawals.markPaid(ctx.context, detached.withdrawalId, 'RECONCILIATION', detached.version, ctx.locked.known.userId, payoutId, evidence.paidAtIso);
      return { after: this.#changed(after), event: { kind: 'RECONCILED_PAID', from: 'RECONCILIATION', reason: body.reasonCode }, detail: { mode: body.mode, voided_payout_id: voidedPayoutId, amount_vnd: safeJsonNumber(ctx.current.amountVnd) } };
    });
  }

  verifyBank(sessionToken: string | undefined, csrf: unknown, shopId: string, versionToken: number, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    return this.#bankCommand('bank_verify', sessionToken, csrf, shopId, versionToken, { shop_id: shopId, version_token: versionToken }, key, meta, async (context, locked) => {
      const after = await this.banks.markVerified(context, shopId, locked.known.userId);
      return this.#bankChanged(after);
    });
  }

  rejectBank(sessionToken: string | undefined, csrf: unknown, shopId: string, versionToken: number, reason: string, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    return this.#bankCommand('bank_reject', sessionToken, csrf, shopId, versionToken, { shop_id: shopId, version_token: versionToken, reason }, key, meta, async (context) => {
      const after = await this.banks.markRejected(context, shopId, reason);
      return this.#bankChanged(after);
    });
  }

  #bankChanged(after: ShopBankRow | undefined): ShopBankRow {
    if (after === undefined) {
      throw new AppError('SHOP_BANK_NOT_FOUND');
    }
    return after;
  }

  #bankCommand(
    command: 'bank_verify' | 'bank_reject',
    sessionToken: string | undefined,
    csrfHeader: unknown,
    shopId: string,
    versionToken: number,
    logicalRequest: JsonObject,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
    apply: (context: TransactionContext, locked: LockedActor) => Promise<ShopBankRow>,
  ): Promise<IdempotentOutcome> {
    const needed = [FINANCE_PERMISSION_WITHDRAWAL_PROCESS] as const;
    return this.actor.precheck(sessionToken, { required: true, header: csrfHeader }).then((known) =>
      this.executor.execute(
        {
          scopeType: PROVISIONING_SCOPE_TYPE,
          scopeId: known.userId,
          operationId: OPERATION[command],
          idempotencyKey,
          logicalRequest,
          replay: {
            kind: 'sensitive',
            authorize: async (context, guard) => {
              if (guard.actor_user_id !== known.userId) {
                throw new AppError('ADMIN_SESSION_INVALID');
              }
              await this.#requireAny(context, known, needed);
              return true;
            },
          },
        },
        async (context) => {
          const { locked } = await this.#requireAny(context, known, needed);
          if ((await this.shops.lockShopForUpdate(context, shopId)) === undefined) {
            throw new AppError('SHOP_NOT_FOUND');
          }
          const bank = await this.banks.lock(context, shopId);
          if (bank === undefined) {
            throw new AppError('SHOP_BANK_NOT_FOUND');
          }
          if (bank.verificationState !== 'UNVERIFIED' || bank.updatedAtMs !== versionToken) {
            throw new AppError('VERSION_CONFLICT');
          }
          const after = await apply(context, locked);
          await this.audit.append(context, {
            requestId: meta.requestId,
            actorType: locked.checked.membership.adminRole,
            actorId: locked.known.userId,
            action: OPERATION[command],
            resourceType: BANK_RESOURCE,
            resourceId: shopId,
            resourceVersion: 1,
            outcome: 'SUCCESS',
            metadata: { state: after.verificationState },
          });
          await this.outbox.append(context, { eventType: 'shop.bank.changed.v1', eventSchemaVersion: 1, resourceType: BANK_RESOURCE, resourceId: shopId, resourceVersion: 1, payload: { shop_id: shopId, state: after.verificationState } });
          return { status: 200, replayGuard: { actor_user_id: known.userId }, payload: { shop_id: shopId, verification_state: after.verificationState } };
        },
      ),
    );
  }

  #expectVersion(current: ShopWithdrawalRow, expected: number): void {
    if (current.version !== expected) {
      throw new AppError('VERSION_CONFLICT');
    }
  }

  #assertNotFuture(evidence: OutgoingEvidence, nowMs: number): void {
    if (evidence.paidAtMs > nowMs + FUTURE_TOLERANCE_MS) {
      throw new AppError('ADMIN_INPUT_INVALID');
    }
  }

  #changed(row: ShopWithdrawalRow | undefined): ShopWithdrawalRow {
    if (row === undefined) {
      throw new AppError('WITHDRAWAL_STATE_CONFLICT');
    }
    return row;
  }

  async #recordPayout(context: TransactionContext, withdrawal: ShopWithdrawalRow, evidence: OutgoingEvidence): Promise<string> {
    const account = await this.accounts.find(context, evidence.systemAccountId);
    if (account === undefined || account.bankId !== evidence.bankId) {
      throw new AppError('FINANCE_BANK_ACCOUNT_NOT_FOUND');
    }
    const payoutId = randomUUID();
    const recorded = await this.withdrawals.insertPayout(context, {
      payoutId,
      withdrawalId: withdrawal.withdrawalId,
      bankId: evidence.bankId,
      systemAccountId: evidence.systemAccountId,
      canonicalTransactionId: evidence.canonicalTransactionId,
      amountVnd: BigInt(evidence.actualAmountVnd),
      occurredAtIso: evidence.paidAtIso,
    });
    if (!recorded) {
      throw new AppError('BANK_TRANSACTION_ALREADY_RECORDED');
    }
    return payoutId;
  }

  #command(
    command: Command,
    sessionToken: string | undefined,
    csrfHeader: unknown,
    withdrawalId: string,
    logicalRequest: JsonObject,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
    needed: readonly FinancePermissionKey[],
    apply: (ctx: CommandContext) => Promise<Applied>,
  ): Promise<IdempotentOutcome> {
    return this.actor.precheck(sessionToken, { required: true, header: csrfHeader }).then((known) =>
      this.executor.execute(
        {
          scopeType: PROVISIONING_SCOPE_TYPE,
          scopeId: known.userId,
          operationId: OPERATION[command],
          idempotencyKey,
          logicalRequest,
          replay: {
            kind: 'sensitive',
            authorize: async (context, guard) => {
              if (guard.actor_user_id !== known.userId) {
                throw new AppError('ADMIN_SESSION_INVALID');
              }
              await this.#requireAny(context, known, needed);
              return true;
            },
          },
        },
        async (context) => {
          const { locked, nowMs, rights } = await this.#requireAny(context, known, needed);
          const found = await this.withdrawals.findById(context, withdrawalId);
          if (found === undefined) {
            throw new AppError('WITHDRAWAL_NOT_FOUND');
          }
          if ((await this.shops.lockShopForUpdate(context, found.shopId)) === undefined) {
            throw new AppError('SHOP_NOT_FOUND');
          }
          const wallet = await this.walletRows.lockById(context, found.walletId);
          if (wallet === undefined) {
            throw new AppError('WITHDRAWAL_NOT_FOUND');
          }
          const current = await this.withdrawals.lockById(context, withdrawalId);
          if (current === undefined || current.shopId !== found.shopId || current.walletId !== found.walletId) {
            throw new AppError('WITHDRAWAL_NOT_FOUND');
          }
          const applied = await apply({ context, locked, nowMs, rights, current, wallet });
          await this.#record(context, locked, meta.requestId, OPERATION[command], applied);
          return { status: 200, replayGuard: { actor_user_id: known.userId }, payload: await this.#detailView(context, locked, withdrawalId) };
        },
      ),
    );
  }

  async #record(context: TransactionContext, locked: LockedActor, requestId: string, action: string, applied: Applied): Promise<void> {
    const row = applied.after;
    await this.withdrawals.insertEvent(context, { eventId: randomUUID(), withdrawalId: row.withdrawalId, kind: applied.event.kind, fromState: applied.event.from, toState: row.state, actorUserId: locked.known.userId, reasonCode: applied.event.reason, version: row.version });
    await this.audit.append(context, {
      requestId,
      actorType: locked.checked.membership.adminRole,
      actorId: locked.known.userId,
      action,
      resourceType: RESOURCE,
      resourceId: row.withdrawalId,
      resourceVersion: row.version,
      outcome: 'SUCCESS',
      metadata: { state: row.state, ...applied.detail },
    });
    await this.outbox.append(context, { eventType: EVENT_CHANGED, eventSchemaVersion: 1, resourceType: RESOURCE, resourceId: row.withdrawalId, resourceVersion: row.version, payload: { withdrawal_id: row.withdrawalId, state: row.state, version: row.version } });
  }

  async #authorize(context: TransactionContext, known: SessionLookup, permission: FinancePermissionKey): Promise<{ locked: LockedActor; nowMs: number }> {
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const nowMs = await freshClockMs(context);
    await this.access.require(context, locked, permission, nowMs);
    return { locked, nowMs };
  }

  async #requireAny(context: TransactionContext, known: SessionLookup, needed: readonly FinancePermissionKey[]): Promise<{ locked: LockedActor; nowMs: number; rights: Rights }> {
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    const nowMs = await freshClockMs(context);
    const rights = await this.#rights(context, locked, nowMs);
    const held: Readonly<Record<string, boolean>> = { [FINANCE_PERMISSION_WITHDRAWAL_PROCESS]: rights.process, [FINANCE_PERMISSION_WITHDRAWAL_CONFIRM]: rights.confirm, [FINANCE_PERMISSION_WITHDRAWAL_RECONCILE]: rights.reconcile };
    if (!needed.some((key) => held[key] === true)) {
      throw new AppError('ADMIN_FORBIDDEN');
    }
    return { locked, nowMs, rights };
  }

  async #rights(context: TransactionContext, locked: LockedActor, nowMs: number): Promise<Rights> {
    const may = async (key: FinancePermissionKey): Promise<boolean> => {
      try {
        await this.access.require(context, locked, key, nowMs);
        return true;
      } catch (error) {
        if (error instanceof AppError && error.code === 'ADMIN_FORBIDDEN') {
          return false;
        }
        throw error;
      }
    };
    return { read: await may(FINANCE_PERMISSION_READ), process: await may(FINANCE_PERMISSION_WITHDRAWAL_PROCESS), confirm: await may(FINANCE_PERMISSION_WITHDRAWAL_CONFIRM), reconcile: await may(FINANCE_PERMISSION_WITHDRAWAL_RECONCILE) };
  }

  async #detailView(context: TransactionContext, locked: LockedActor, withdrawalId: string): Promise<JsonObject> {
    const row = await this.withdrawals.findById(context, withdrawalId);
    if (row === undefined) {
      throw new AppError('WITHDRAWAL_NOT_FOUND');
    }
    const nowMs = await freshClockMs(context);
    const rights = await this.#rights(context, locked, nowMs);
    const identities = await this.shops.identitiesOf(context, [row.shopId]);
    const events = await this.withdrawals.listEvents(context, withdrawalId);
    const me = locked.known.userId;
    const isOwner = row.processingOwnerUserId === me;
    const showFull = (row.state === 'PROCESSING' && isOwner && (rights.process || rights.confirm)) || (row.state === 'RECONCILIATION' && (rights.reconcile || (isOwner && rights.process)));
    const payout = row.bankRecordId === null ? undefined : await this.withdrawals.findPayout(context, row.bankRecordId);
    return {
      ...summary(row, identities.get(row.shopId)),
      destination: showFull
        ? { bank_code: row.bankCode, bank_name: row.bankName, account_number: row.accountNumber, account_holder: row.accountHolder, full: true }
        : { bank_code: row.bankCode, bank_name: row.bankName, account_number_masked: maskAccountNumber(row.accountNumber), account_holder_masked: maskName(row.accountHolder), full: false },
      snapshot_current: row.state === 'PENDING' ? await this.withdrawals.bankSnapshotIsCurrent(context, row.withdrawalId) : null,
      processing: row.processingOwnerUserId === null ? null : { started_at: iso(row.processingStartedAtMs ?? row.createdAtMs), is_owner: isOwner },
      reconciliation: row.reconciliationReason === null ? null : { reason_code: row.reconciliationReason, reported_at: iso(row.reconciliationReportedAtMs ?? row.createdAtMs) },
      outgoing: payout === undefined ? null : { bank_id: payout.bankId, amount_vnd: safeJsonNumber(payout.amountVnd), occurred_at: iso(payout.occurredAtMs), matches_amount: payout.amountVnd === row.amountVnd },
      paid_at: row.paidAtMs === null ? null : iso(row.paidAtMs),
      outcome: row.outcome,
      events: events.map((event) => ({ kind: event.kind, from_state: event.fromState, to_state: event.toState, reason_code: event.reasonCode, at: iso(event.createdAtMs), by_me: event.actorUserId === me })),
      rights: { can_process: rights.process && row.state === 'PENDING', can_confirm: rights.confirm && row.state === 'PROCESSING' && isOwner, can_report: row.state === 'PROCESSING' && ((rights.process && isOwner) || rights.reconcile), can_reconcile: rights.reconcile && row.state === 'RECONCILIATION' },
    };
  }
}

interface CommandContext {
  readonly context: TransactionContext;
  readonly locked: LockedActor;
  readonly nowMs: number;
  readonly rights: Rights;
  readonly current: ShopWithdrawalRow;
  readonly wallet: Awaited<ReturnType<ShopWalletRepository['lockById']>> & object;
}

interface Applied {
  readonly after: ShopWithdrawalRow;
  readonly event: { readonly kind: ShopWithdrawalEventKind; readonly from: ShopWithdrawalRow['state'] | null; readonly reason: string | null };
  readonly detail: Readonly<Record<string, string | number>>;
}

function evidenceJson(e: OutgoingEvidence): JsonObject {
  return { actual_amount_vnd: e.actualAmountVnd, bank_id: e.bankId, system_owned_account_id: e.systemAccountId, canonical_transaction_id: e.canonicalTransactionId, paid_at: e.paidAtIso };
}

function identityView(identity: { name: string; phone: string } | undefined): JsonObject {
  return identity === undefined ? { name_masked: null, phone_masked: null } : { name_masked: maskName(identity.name), phone_masked: maskPhone(identity.phone) };
}

function summary(row: ShopWithdrawalRow, identity: { name: string; phone: string } | undefined): JsonObject {
  return {
    withdrawal_id: row.withdrawalId,
    request_code: shopRequestCodeOf(row.withdrawalId),
    kind: 'SHOP',
    shop_id: row.shopId,
    shop: identityView(identity),
    amount_vnd: safeJsonNumber(row.amountVnd),
    state: row.state,
    version: row.version,
    created_at: iso(row.createdAtMs),
    resolved_at: row.resolvedAtMs === null ? null : iso(row.resolvedAtMs),
    destination_bank: row.bankName,
    destination_masked: maskAccountNumber(row.accountNumber),
  };
}

function bankSummary(row: ShopBankRow, identity: { name: string; phone: string } | undefined): JsonObject {
  return {
    shop_id: row.shopId,
    shop: identityView(identity),
    bank_code: row.bankCode,
    bank_name: row.bankName,
    account_number_masked: maskAccountNumber(row.accountNumber),
    account_holder: row.accountHolder,
    verification_state: row.verificationState,
    version_token: row.updatedAtMs,
  };
}
