import { topupTransferCodeOf } from '../../finance/wallet-topup/topup-transfer-code';
import { Inject, Injectable } from '@nestjs/common';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { FinanceAccessParticipant } from '../../finance/finance-access/finance-access-participant';
import { FinancePermissionKey, FINANCE_PERMISSION_READ, FINANCE_PERMISSION_TOPUP_RECORD } from '../../finance/finance-access/finance-access-constants';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminTopupRow, TopupRequestRepository } from '../../finance/wallet/topup-request-repository';
import { SystemBankAccountRepository } from '../../finance/wallet/system-bank-account-repository';
import { TopupPostingService } from '../../finance/wallet/topup-posting-service';
import { encodeCursor } from '../../finance/wallet-topup/topup-request-validation';
import { AdminTopupListQuery, ConfirmBody, RejectBody, SepayDismissBody } from './admin-topup-validation';
import { SepaySettlementRepository } from '../../integrations/sepay/sepay-settlement-repository';

type Command = 'confirm' | 'reject';
const OPERATION: Readonly<Record<Command, string>> = { confirm: 'admin.wallet_topup.confirm.v1', reject: 'admin.wallet_topup.reject.v1' };
const RESOURCE = 'wallet_topup_request';
const EVENT_CHANGED = 'wallet.topup_request.changed.v1';
const OPERATION_SEPAY_DISMISS = 'admin.sepay_inbox.dismissed.v1';
const SEPAY_RESOURCE = 'sepay_transfer_inbox';
const SEPAY_QUEUE_LIMIT = 50;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const iso = (ms: number): string => new Date(ms).toISOString();

@Injectable()
export class AdminTopupService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly access: FinanceAccessParticipant,
    private readonly drivers: DriverRepository,
    private readonly requests: TopupRequestRepository,
    private readonly posting: TopupPostingService,
    private readonly accounts: SystemBankAccountRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly evidence: SepaySettlementRepository,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async list(sessionToken: string | undefined, query: AdminTopupListQuery): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known, 'read', FINANCE_PERMISSION_READ);
      const rows = await this.requests.listForAdmin(context, { state: query.state, limit: query.limit + 1, after: query.after });
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return { items: page.map(view), next_cursor: rows.length > query.limit && last !== undefined ? encodeCursor(last.createdAtMs, last.requestId) : null };
    });
  }

  async receivingAccounts(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known, 'read', FINANCE_PERMISSION_TOPUP_RECORD);
      const rows = await this.accounts.list(context);
      return { accounts: rows.map((row) => ({ account_id: row.accountId, bank_id: row.bankId, account_number_masked: `****${row.accountNumber.slice(-4)}`, can_receive: row.canReceive })) };
    });
  }

  async detail(sessionToken: string | undefined, requestId: string): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known, 'read', FINANCE_PERMISSION_READ);
      const row = await this.requests.findForAdmin(context, requestId);
      if (row === undefined) {
        throw new AppError('TOPUP_REQUEST_NOT_FOUND');
      }
      return view(row);
    });
  }

  reject(sessionToken: string | undefined, csrfHeader: unknown, requestId: string, body: RejectBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    return this.#command('reject', sessionToken, csrfHeader, requestId, { request_id: requestId, expected_version: body.expectedVersion, reason_code: body.reasonCode }, key, meta, undefined, async (context, locked, driverClosed, row) => {
      void driverClosed;
      const after = await this.#resolve(context, row, body.expectedVersion, 'REJECTED', locked);
      await this.#record(context, locked, meta.requestId, OPERATION.reject, after, { reason_code: body.reasonCode });
      return after;
    });
  }

  confirm(sessionToken: string | undefined, csrfHeader: unknown, requestId: string, body: ConfirmBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const logical = {
      request_id: requestId,
      expected_version: body.expectedVersion,
      actual_amount_vnd: body.actualAmountVnd,
      bank_id: body.bankId,
      system_owned_account_id: body.systemAccountId,
      canonical_transaction_id: body.canonicalTransactionId,
      received_at: body.receivedAtIso,
    };
    const transfer = { systemAccountId: body.systemAccountId, reference: body.canonicalTransactionId, amountVnd: BigInt(body.actualAmountVnd) };
    return this.#command('confirm', sessionToken, csrfHeader, requestId, logical, key, meta, transfer, async (context, locked, driverClosed, row, nowMs) => {
      if (driverClosed) {
        throw new AppError('DRIVER_STATE_CONFLICT');
      }
      if (body.receivedAtMs > nowMs + FUTURE_TOLERANCE_MS) {
        throw new AppError('ADMIN_INPUT_INVALID');
      }
      await this.posting.creditTopup(context, {
        walletId: row.walletId,
        driverId: row.driverId,
        requestId: row.requestId,
        bankId: body.bankId,
        systemAccountId: body.systemAccountId,
        canonicalTransactionId: body.canonicalTransactionId,
        actualAmountVnd: BigInt(body.actualAmountVnd),
        receivedAtIso: body.receivedAtIso,
        settledBy: { kind: 'ADMIN', userId: locked.known.userId },
      });
      const after = await this.#resolve(context, row, body.expectedVersion, 'CONFIRMED', locked);
      const accountNumber = await this.accounts.accountNumberOf(context, body.systemAccountId);
      if (accountNumber !== undefined) {
        await this.evidence.linkManualConfirmation(context, { accountNumber, referenceCode: body.canonicalTransactionId, amountVnd: BigInt(body.actualAmountVnd), requestId: row.requestId });
      }
      await this.#record(context, locked, meta.requestId, OPERATION.confirm, after, { requested_amount_vnd: Number(row.amountRequestedVnd), actual_amount_vnd: body.actualAmountVnd });
      return after;
    });
  }

  async sepayQueue(sessionToken: string | undefined): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    return this.transactions.withTransaction(async (context) => {
      await setBusinessLockTimeout(context, this.#lockTimeoutMs);
      await this.#authorize(context, known, 'read', FINANCE_PERMISSION_READ);
      const rows = await this.evidence.listNeedsAdmin(context, SEPAY_QUEUE_LIMIT);
      return {
        items: rows.map((row) => ({
          inbox_id: row.inboxId,
          received_at: iso(row.receivedAtMs),
          transaction_at: row.transactionAtIso,
          gateway: row.gateway,
          account_last4: row.accountLast4,
          account_number: row.accountNumber,
          amount_vnd: row.transferAmountVnd,
          code: row.code,
          reference_code: row.referenceCode,
          reason_code: row.reason,
          content: row.content,
        })),
      };
    });
  }

  dismissSepayEvidence(sessionToken: string | undefined, csrfHeader: unknown, inboxId: string, body: SepayDismissBody, meta: { requestId: string }): Promise<JsonObject> {
    return this.actor.precheck(sessionToken, { required: true, header: csrfHeader }).then((known) =>
      this.transactions.withTransaction(async (context) => {
        await setBusinessLockTimeout(context, this.#lockTimeoutMs);
        const { locked } = await this.#authorize(context, known, 'read', FINANCE_PERMISSION_TOPUP_RECORD);
        const closed = await this.evidence.dismissNeedsAdmin(context, inboxId, body.reasonCode);
        if (closed === undefined) {
          throw new AppError('TOPUP_REQUEST_STATE_CONFLICT');
        }
        await this.audit.append(context, {
          requestId: meta.requestId,
          actorType: locked.checked.membership.adminRole,
          actorId: locked.known.userId,
          action: OPERATION_SEPAY_DISMISS,
          resourceType: SEPAY_RESOURCE,
          resourceId: inboxId,
          resourceVersion: null,
          outcome: 'SUCCESS',
          reasonCode: body.reasonCode,
          metadata: { previous_reason: closed.previousReason ?? '' },
        });
        return { inbox_id: inboxId, state: 'IGNORED', reason_code: body.reasonCode };
      }),
    );
  }

  #command(
    command: Command,
    sessionToken: string | undefined,
    csrfHeader: unknown,
    requestId: string,
    logicalRequest: JsonObject,
    idempotencyKey: string | readonly string[] | undefined,
    meta: { requestId: string },
    transfer: { readonly systemAccountId: string; readonly reference: string; readonly amountVnd: bigint } | undefined,
    apply: (context: TransactionContext, locked: LockedActor, driverClosed: boolean, row: AdminTopupRow, nowMs: number) => Promise<AdminTopupRow | { requestId: string }>,
  ): Promise<IdempotentOutcome> {
    void meta;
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
              await this.#authorize(context, known, 'read', FINANCE_PERMISSION_TOPUP_RECORD);
              return true;
            },
          },
        },
        async (context) => {
          const { locked, nowMs } = await this.#authorize(context, known, 'read', FINANCE_PERMISSION_TOPUP_RECORD);
          if (transfer !== undefined) {
            const transferAccount = await this.accounts.accountNumberOf(context, transfer.systemAccountId);
            if (transferAccount !== undefined) {
              await this.evidence.lockTransfer(context, transferAccount, transfer.reference, transfer.amountVnd.toString());
            }
          }
          const found = await this.requests.findById(context, requestId);
          if (found === undefined) {
            throw new AppError('TOPUP_REQUEST_NOT_FOUND');
          }
          const driver = await this.drivers.lockById(context, found.driverId);
          if (driver === undefined) {
            throw new AppError('DRIVER_NOT_FOUND');
          }
          if (!(await this.posting.lockWalletOf(context, found.walletId, found.driverId))) {
            throw new AppError('TOPUP_REQUEST_NOT_FOUND');
          }
          const current = await this.requests.lockById(context, requestId);
          if (current === undefined || current.driverId !== found.driverId || current.walletId !== found.walletId) {
            throw new AppError('TOPUP_REQUEST_NOT_FOUND');
          }
          if (current.state !== 'PENDING') {
            throw new AppError('TOPUP_REQUEST_STATE_CONFLICT');
          }
          if (current.version !== JSON.parse(JSON.stringify(logicalRequest)).expected_version) {
            throw new AppError('VERSION_CONFLICT');
          }
          const row: AdminTopupRow = { ...current, actualAmountVnd: null, receivedAtMs: null };
          await apply(context, locked, driver.status === 'CLOSED', row, nowMs);
          const after = await this.requests.findForAdmin(context, requestId);
          if (after === undefined) {
            throw new AppError('TOPUP_REQUEST_NOT_FOUND');
          }
          return { status: 200, replayGuard: { actor_user_id: known.userId }, payload: view(after) };
        },
      ),
    );
  }

  async #resolve(context: TransactionContext, row: AdminTopupRow, expectedVersion: number, state: 'CONFIRMED' | 'REJECTED', locked: LockedActor): Promise<AdminTopupRow> {
    const resolved = await this.requests.resolve(context, row.requestId, expectedVersion, state, { kind: 'ADMIN', userId: locked.known.userId });
    if (resolved === undefined) {
      throw new AppError('TOPUP_REQUEST_STATE_CONFLICT');
    }
    return { ...resolved, actualAmountVnd: null, receivedAtMs: null };
  }

  async #record(context: TransactionContext, locked: LockedActor, requestId: string, action: string, row: AdminTopupRow, detail: Readonly<Record<string, string | number>>): Promise<void> {
    await this.audit.append(context, {
      requestId,
      actorType: locked.checked.membership.adminRole,
      actorId: locked.known.userId,
      action,
      resourceType: RESOURCE,
      resourceId: row.requestId,
      resourceVersion: row.version,
      outcome: 'SUCCESS',
      metadata: { state: row.state, ...detail },
    });
    await this.outbox.append(context, {
      eventType: EVENT_CHANGED,
      eventSchemaVersion: 1,
      resourceType: RESOURCE,
      resourceId: row.requestId,
      resourceVersion: row.version,
      payload: {
        request_id: row.requestId,
        state: row.state,
        version: row.version,
        ...(row.state === 'CONFIRMED' && typeof detail.actual_amount_vnd === 'number' ? { actual_amount_vnd: detail.actual_amount_vnd } : {}),
      },
    });
  }

  async #authorize(context: TransactionContext, known: SessionLookup, mode: 'read' | 'write', permission: FinancePermissionKey): Promise<{ locked: LockedActor; nowMs: number }> {
    const locked = await this.actor.lock(context, known, { user: mode, factor: 'read' });
    const nowMs = await freshClockMs(context);
    await this.access.require(context, locked, permission, nowMs);
    return { locked, nowMs };
  }
}

function view(row: AdminTopupRow): JsonObject {
  return {
    request_id: row.requestId,
    transfer_code: topupTransferCodeOf(row.requestId),
    driver_id: row.driverId,
    amount_requested_vnd: Number(row.amountRequestedVnd),
    actual_amount_vnd: row.actualAmountVnd === null ? null : Number(row.actualAmountVnd),
    state: row.state,
    version: row.version,
    created_at: iso(row.createdAtMs),
    resolved_at: row.resolvedAtMs === null ? null : iso(row.resolvedAtMs),
    reported_at: row.reportedAtMs === null ? null : iso(row.reportedAtMs),
    received_at: row.receivedAtMs === null ? null : iso(row.receivedAtMs),
  };
}
