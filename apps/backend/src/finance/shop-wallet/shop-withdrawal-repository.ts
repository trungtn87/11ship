import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { MAX_WALLET_VND } from '../wallet/wallet-types';

// SQL of app.shop_wallet_withdrawals, its event trail and its outgoing payouts (Owner decision 2026-12-07). Same discipline as the Shipper's WithdrawalRepository:
// nothing here decides; every transition is ONE conditional UPDATE (state and version in the WHERE), so a racing writer updates zero rows and gets undefined. The bank
// snapshot is copied by the database from the shop's own VERIFIED bank row in the same statement that inserts the withdrawal.

export type ShopWithdrawalState = 'PENDING' | 'PROCESSING' | 'RECONCILIATION' | 'PAID' | 'CANCELLED';
export const SHOP_WITHDRAWAL_STATES: readonly ShopWithdrawalState[] = ['PENDING', 'PROCESSING', 'RECONCILIATION', 'PAID', 'CANCELLED'];
export type ShopReconciliationReason = 'UNKNOWN_OUTCOME' | 'AMOUNT_MISMATCH' | 'DESTINATION_MISMATCH' | 'TAKEOVER_NEEDED';
export type ShopWithdrawalOutcome = 'PAID' | 'CANCELLED_BY_SHOP' | 'CONFIRMED_NOT_SENT_FINAL';
export type ShopWithdrawalEventKind =
  | 'CREATED'
  | 'CANCELLED'
  | 'PROCESSING_STARTED'
  | 'PAID'
  | 'RECONCILIATION_REPORTED'
  | 'RECONCILIATION_UNKNOWN'
  | 'RECONCILED_PAID'
  | 'RECONCILED_NOT_SENT';

export interface ShopWithdrawalRow {
  readonly withdrawalId: string;
  readonly walletId: string;
  readonly shopId: string;
  readonly amountVnd: bigint;
  readonly state: ShopWithdrawalState;
  readonly version: number;
  readonly bankCode: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountHolder: string;
  readonly createdByUserId: string;
  readonly processingOwnerUserId: string | null;
  readonly processingStartedAtMs: number | null;
  readonly reconciliationReason: ShopReconciliationReason | null;
  readonly reconciliationReportedAtMs: number | null;
  readonly bankRecordId: string | null;
  readonly outcome: ShopWithdrawalOutcome | null;
  readonly resolvedAtMs: number | null;
  readonly paidAtMs: number | null;
  readonly createdAtMs: number;
}

export interface ShopWithdrawalCursor {
  readonly createdAtMs: number;
  readonly withdrawalId: string;
}

export interface ShopWithdrawalEventRow {
  readonly kind: ShopWithdrawalEventKind;
  readonly fromState: ShopWithdrawalState | null;
  readonly toState: ShopWithdrawalState;
  readonly actorUserId: string;
  readonly reasonCode: string | null;
  readonly createdAtMs: number;
}

export interface ShopPayoutRecord {
  readonly payoutId: string;
  readonly bankId: string;
  readonly systemAccountId: string;
  readonly amountVnd: bigint;
  readonly occurredAtMs: number;
}

interface Raw {
  withdrawal_id: string;
  wallet_id: string;
  shop_id: string;
  amount_vnd: string;
  state: string;
  version: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  created_by_user_id: string;
  processing_owner_user_id: string | null;
  processing_ms: string | null;
  reconciliation_reason: string | null;
  reconciliation_ms: string | null;
  bank_record_id: string | null;
  outcome: string | null;
  resolved_ms: string | null;
  paid_ms: string | null;
  created_ms: string;
}

const COLUMNS = `w.withdrawal_id::text AS withdrawal_id, w.wallet_id::text AS wallet_id, w.shop_id::text AS shop_id, w.amount_vnd::text AS amount_vnd, w.state,
  w.version::text AS version, w.bank_code, w.bank_name, w.account_number, w.account_holder, w.created_by_user_id::text AS created_by_user_id,
  w.processing_owner_user_id::text AS processing_owner_user_id, (extract(epoch FROM w.processing_started_at) * 1000)::bigint::text AS processing_ms, w.reconciliation_reason,
  (extract(epoch FROM w.reconciliation_reported_at) * 1000)::bigint::text AS reconciliation_ms, w.bank_record_id::text AS bank_record_id, w.outcome,
  (extract(epoch FROM w.resolved_at) * 1000)::bigint::text AS resolved_ms, (extract(epoch FROM w.paid_at) * 1000)::bigint::text AS paid_ms,
  (extract(epoch FROM w.created_at) * 1000)::bigint::text AS created_ms`;

function safeNumber(raw: unknown): number {
  const value = typeof raw === 'string' && /^[0-9]{1,16}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return value;
}
const optionalNumber = (raw: string | null): number | null => (raw === null ? null : safeNumber(raw));

function toWithdrawal(row: Raw): ShopWithdrawalRow {
  if (!SHOP_WITHDRAWAL_STATES.includes(row.state as ShopWithdrawalState) || !/^[0-9]{1,16}$/.test(row.amount_vnd)) {
    throw new TechnicalError('internal', 'Database returned an unexpected withdrawal');
  }
  const amount = BigInt(row.amount_vnd);
  if (amount <= 0n || amount > MAX_WALLET_VND) {
    throw new TechnicalError('internal', 'Database returned an unexpected withdrawal amount');
  }
  return {
    withdrawalId: row.withdrawal_id,
    walletId: row.wallet_id,
    shopId: row.shop_id,
    amountVnd: amount,
    state: row.state as ShopWithdrawalState,
    version: safeNumber(row.version),
    bankCode: row.bank_code,
    bankName: row.bank_name,
    accountNumber: row.account_number,
    accountHolder: row.account_holder,
    createdByUserId: row.created_by_user_id,
    processingOwnerUserId: row.processing_owner_user_id,
    processingStartedAtMs: optionalNumber(row.processing_ms),
    reconciliationReason: row.reconciliation_reason as ShopReconciliationReason | null,
    reconciliationReportedAtMs: optionalNumber(row.reconciliation_ms),
    bankRecordId: row.bank_record_id,
    outcome: row.outcome as ShopWithdrawalOutcome | null,
    resolvedAtMs: optionalNumber(row.resolved_ms),
    paidAtMs: optionalNumber(row.paid_ms),
    createdAtMs: safeNumber(row.created_ms),
  };
}

const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;

@Injectable()
export class ShopWithdrawalRepository {
  /**
   * Inserts a PENDING withdrawal at version 1 and snapshots, in the SAME statement, the shop's bank account, but only while it is VERIFIED. Returns undefined
   * when there is no verified account (nothing is written). The ledger debit is written by the caller right after (its foreign key is deferred).
   */
  async insertPending(context: TransactionContext, input: { withdrawalId: string; walletId: string; shopId: string; amountVnd: bigint; createdByUserId: string }): Promise<ShopWithdrawalRow | undefined> {
    const result = await context.query<Raw>(
      `WITH inserted AS (
         INSERT INTO app.shop_wallet_withdrawals (withdrawal_id, wallet_id, shop_id, amount_vnd, state, version, bank_code, bank_name, account_number, account_holder,
                                                  bank_snapshot_at, bank_verified_at, created_by_user_id, created_at, updated_at)
         SELECT $1::uuid, $2::uuid, $3::uuid, $4::bigint, 'PENDING', 1, b.bank_code, b.bank_name, b.account_number, b.account_holder, b.updated_at, b.verified_at, $5::uuid, ${CLOCK}, ${CLOCK}
           FROM app.shop_bank_accounts b
          WHERE b.shop_id = $3::uuid AND b.verification_state = 'VERIFIED' AND b.verified_at IS NOT NULL
         RETURNING *
       )
       SELECT ${COLUMNS} FROM inserted w`,
      [input.withdrawalId, input.walletId, input.shopId, input.amountVnd.toString(), input.createdByUserId],
    );
    return result.rows[0] === undefined ? undefined : toWithdrawal(result.rows[0]);
  }

  async findById(context: TransactionContext, withdrawalId: string): Promise<ShopWithdrawalRow | undefined> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = $1::uuid`, [withdrawalId]);
    return result.rows[0] === undefined ? undefined : toWithdrawal(result.rows[0]);
  }

  async lockById(context: TransactionContext, withdrawalId: string): Promise<ShopWithdrawalRow | undefined> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = $1::uuid FOR UPDATE`, [withdrawalId]);
    return result.rows[0] === undefined ? undefined : toWithdrawal(result.rows[0]);
  }

  async findOwned(context: TransactionContext, withdrawalId: string, shopId: string): Promise<ShopWithdrawalRow | undefined> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = $1::uuid AND w.shop_id = $2::uuid`, [withdrawalId, shopId]);
    return result.rows[0] === undefined ? undefined : toWithdrawal(result.rows[0]);
  }

  async lockOwned(context: TransactionContext, withdrawalId: string, shopId: string): Promise<ShopWithdrawalRow | undefined> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = $1::uuid AND w.shop_id = $2::uuid FOR UPDATE`, [withdrawalId, shopId]);
    return result.rows[0] === undefined ? undefined : toWithdrawal(result.rows[0]);
  }

  async listForShop(context: TransactionContext, shopId: string, options: { state: ShopWithdrawalState | undefined; limit: number; after: ShopWithdrawalCursor | undefined }): Promise<ShopWithdrawalRow[]> {
    const result = await context.query<Raw>(
      `SELECT ${COLUMNS} FROM app.shop_wallet_withdrawals w
        WHERE w.shop_id = $1::uuid AND ($2::text IS NULL OR w.state = $2::text)
          AND ($3::bigint IS NULL OR (w.created_at, w.withdrawal_id) < ('epoch'::timestamptz + $3::bigint * interval '1 millisecond', $4::uuid))
        ORDER BY w.created_at DESC, w.withdrawal_id DESC LIMIT $5::int`,
      [shopId, options.state ?? null, options.after?.createdAtMs ?? null, options.after?.withdrawalId ?? null, options.limit],
    );
    return result.rows.map(toWithdrawal);
  }

  async listForAdmin(context: TransactionContext, options: { state: ShopWithdrawalState | undefined; limit: number; after: ShopWithdrawalCursor | undefined }): Promise<ShopWithdrawalRow[]> {
    const result = await context.query<Raw>(
      `SELECT ${COLUMNS} FROM app.shop_wallet_withdrawals w
        WHERE ($1::text IS NULL OR w.state = $1::text)
          AND ($2::bigint IS NULL OR (w.created_at, w.withdrawal_id) < ('epoch'::timestamptz + $2::bigint * interval '1 millisecond', $3::uuid))
        ORDER BY w.created_at DESC, w.withdrawal_id DESC LIMIT $4::int`,
      [options.state ?? null, options.after?.createdAtMs ?? null, options.after?.withdrawalId ?? null, options.limit],
    );
    return result.rows.map(toWithdrawal);
  }

  /** How many withdrawals of the shop are not finished (PENDING, PROCESSING, RECONCILIATION). */
  async openCount(context: TransactionContext, shopId: string): Promise<number> {
    const result = await context.query<{ n: string }>(`SELECT count(*)::text AS n FROM app.shop_wallet_withdrawals WHERE shop_id = $1::uuid AND state IN ('PENDING', 'PROCESSING', 'RECONCILIATION')`, [shopId]);
    return safeNumber(result.rows[0]?.n);
  }

  /** True while the shop's bank account is STILL the exact verified one the withdrawal was snapshotted from (not edited, re-verified, rejected or missing). */
  async bankSnapshotIsCurrent(context: TransactionContext, withdrawalId: string): Promise<boolean> {
    const result = await context.query<{ current: boolean }>(
      `SELECT (b.verification_state = 'VERIFIED' AND b.updated_at = w.bank_snapshot_at AND b.verified_at = w.bank_verified_at
               AND b.bank_code = w.bank_code AND b.account_number = w.account_number AND b.account_holder = w.account_holder) AS current
         FROM app.shop_wallet_withdrawals w JOIN app.shop_bank_accounts b ON b.shop_id = w.shop_id WHERE w.withdrawal_id = $1::uuid`,
      [withdrawalId],
    );
    return result.rows[0]?.current === true;
  }

  async cancelByShop(context: TransactionContext, withdrawalId: string, expectedVersion: number, actorUserId: string): Promise<ShopWithdrawalRow | undefined> {
    return this.#update(
      context,
      `UPDATE app.shop_wallet_withdrawals w SET state = 'CANCELLED', outcome = 'CANCELLED_BY_SHOP', resolved_by_user_id = $3::uuid, resolved_at = ${CLOCK}, updated_at = ${CLOCK}, version = w.version + 1
        WHERE w.withdrawal_id = $1::uuid AND w.state = 'PENDING' AND w.version = $2::bigint RETURNING w.*`,
      [withdrawalId, expectedVersion, actorUserId],
    );
  }

  async startProcessing(context: TransactionContext, withdrawalId: string, expectedVersion: number, ownerUserId: string, attemptId: string): Promise<ShopWithdrawalRow | undefined> {
    return this.#update(
      context,
      `UPDATE app.shop_wallet_withdrawals w SET state = 'PROCESSING', processing_owner_user_id = $3::uuid, processing_attempt_id = $4::uuid, processing_started_at = ${CLOCK},
              updated_at = ${CLOCK}, version = w.version + 1
        WHERE w.withdrawal_id = $1::uuid AND w.state = 'PENDING' AND w.version = $2::bigint RETURNING w.*`,
      [withdrawalId, expectedVersion, ownerUserId, attemptId],
    );
  }

  async reportReconciliation(context: TransactionContext, withdrawalId: string, expectedVersion: number, reason: ShopReconciliationReason, reporterUserId: string, bankRecordId: string | null): Promise<ShopWithdrawalRow | undefined> {
    return this.#update(
      context,
      `UPDATE app.shop_wallet_withdrawals w SET state = 'RECONCILIATION', reconciliation_reason = $3, reconciliation_reported_by_user_id = $4::uuid, reconciliation_reported_at = ${CLOCK},
              bank_record_id = $5::uuid, updated_at = ${CLOCK}, version = w.version + 1
        WHERE w.withdrawal_id = $1::uuid AND w.state = 'PROCESSING' AND w.version = $2::bigint RETURNING w.*`,
      [withdrawalId, expectedVersion, reason, reporterUserId, bankRecordId],
    );
  }

  async touchReconciliation(context: TransactionContext, withdrawalId: string, expectedVersion: number): Promise<ShopWithdrawalRow | undefined> {
    return this.#update(
      context,
      `UPDATE app.shop_wallet_withdrawals w SET updated_at = ${CLOCK}, version = w.version + 1 WHERE w.withdrawal_id = $1::uuid AND w.state = 'RECONCILIATION' AND w.version = $2::bigint RETURNING w.*`,
      [withdrawalId, expectedVersion],
    );
  }

  async markPaid(context: TransactionContext, withdrawalId: string, from: 'PROCESSING' | 'RECONCILIATION', expectedVersion: number, actorUserId: string, payoutId: string, paidAtIso: string): Promise<ShopWithdrawalRow | undefined> {
    return this.#update(
      context,
      `UPDATE app.shop_wallet_withdrawals w SET state = 'PAID', outcome = 'PAID', bank_record_id = COALESCE(w.bank_record_id, $4::uuid), resolved_by_user_id = $3::uuid, resolved_at = ${CLOCK},
              paid_at = $5::timestamptz, updated_at = ${CLOCK}, version = w.version + 1
        WHERE w.withdrawal_id = $1::uuid AND w.state = $6 AND w.version = $2::bigint RETURNING w.*`,
      [withdrawalId, expectedVersion, actorUserId, payoutId, paidAtIso, from],
    );
  }

  async resolveNotSent(context: TransactionContext, withdrawalId: string, expectedVersion: number, actorUserId: string): Promise<ShopWithdrawalRow | undefined> {
    return this.#update(
      context,
      `UPDATE app.shop_wallet_withdrawals w SET state = 'CANCELLED', outcome = 'CONFIRMED_NOT_SENT_FINAL', resolved_by_user_id = $3::uuid, resolved_at = ${CLOCK}, updated_at = ${CLOCK}, version = w.version + 1
        WHERE w.withdrawal_id = $1::uuid AND w.state = 'RECONCILIATION' AND w.version = $2::bigint AND w.bank_record_id IS NULL RETURNING w.*`,
      [withdrawalId, expectedVersion, actorUserId],
    );
  }

  async #update(context: TransactionContext, sql: string, params: readonly unknown[]): Promise<ShopWithdrawalRow | undefined> {
    const result = await context.query<Raw>(`WITH changed AS (${sql}) SELECT ${COLUMNS} FROM changed w`, [...params]);
    return result.rows[0] === undefined ? undefined : toWithdrawal(result.rows[0]);
  }

  async insertEvent(context: TransactionContext, input: { eventId: string; withdrawalId: string; kind: ShopWithdrawalEventKind; fromState: ShopWithdrawalState | null; toState: ShopWithdrawalState; actorUserId: string; reasonCode: string | null; version: number }): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_wallet_withdrawal_events (event_id, withdrawal_id, kind, from_state, to_state, actor_user_id, reason_code, withdrawal_version, created_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7, $8::bigint, ${CLOCK})`,
      [input.eventId, input.withdrawalId, input.kind, input.fromState, input.toState, input.actorUserId, input.reasonCode, input.version],
    );
  }

  async listEvents(context: TransactionContext, withdrawalId: string): Promise<ShopWithdrawalEventRow[]> {
    const result = await context.query<{ kind: string; from_state: string | null; to_state: string; actor_user_id: string; reason_code: string | null; created_ms: string }>(
      `SELECT e.kind, e.from_state, e.to_state, e.actor_user_id::text AS actor_user_id, e.reason_code, (extract(epoch FROM e.created_at) * 1000)::bigint::text AS created_ms
         FROM app.shop_wallet_withdrawal_events e WHERE e.withdrawal_id = $1::uuid ORDER BY e.created_at, e.event_id`,
      [withdrawalId],
    );
    return result.rows.map((row) => ({ kind: row.kind as ShopWithdrawalEventKind, fromState: row.from_state as ShopWithdrawalState | null, toState: row.to_state as ShopWithdrawalState, actorUserId: row.actor_user_id, reasonCode: row.reason_code, createdAtMs: safeNumber(row.created_ms) }));
  }

  /**
   * Records the outgoing payout. Its identity is claimed in the shared registry (wallet_bank_transaction_claims): a transaction already recorded by anyone, a
   * Shipper payout included, is refused with BANK_TRANSACTION_ALREADY_RECORDED and nothing is written. False: this very identity is already one of our payouts.
   */
  async insertPayout(context: TransactionContext, input: { payoutId: string; withdrawalId: string; bankId: string; systemAccountId: string; canonicalTransactionId: string; amountVnd: bigint; occurredAtIso: string }): Promise<boolean> {
    try {
      const result = await context.query(
        `INSERT INTO app.shop_wallet_withdrawal_payouts (payout_id, withdrawal_id, bank_id, system_account_id, canonical_transaction_id, amount_vnd, occurred_at, created_at)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::bigint, $7::timestamptz, ${CLOCK}) ON CONFLICT (bank_id, system_account_id, canonical_transaction_id) DO NOTHING`,
        [input.payoutId, input.withdrawalId, input.bankId, input.systemAccountId, input.canonicalTransactionId, input.amountVnd.toString(), input.occurredAtIso],
      );
      return result.rowCount === 1;
    } catch (error) {
      // The claim of a transaction that already belongs to someone else raises unique_violation; the caller's whole command rolls back with this refusal.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        throw new AppError('BANK_TRANSACTION_ALREADY_RECORDED');
      }
      throw error;
    }
  }

  async findPayout(context: TransactionContext, payoutId: string): Promise<ShopPayoutRecord | undefined> {
    const result = await context.query<{ payout_id: string; bank_id: string; system_account_id: string; amount_vnd: string; occurred_ms: string }>(
      `SELECT p.payout_id::text AS payout_id, p.bank_id, p.system_account_id::text AS system_account_id, p.amount_vnd::text AS amount_vnd, (extract(epoch FROM p.occurred_at) * 1000)::bigint::text AS occurred_ms
         FROM app.shop_wallet_withdrawal_payouts p WHERE p.payout_id = $1::uuid`,
      [payoutId],
    );
    const row = result.rows[0];
    if (row === undefined || !/^[0-9]{1,16}$/.test(row.amount_vnd)) {
      return undefined;
    }
    return { payoutId: row.payout_id, bankId: row.bank_id, systemAccountId: row.system_account_id, amountVnd: BigInt(row.amount_vnd), occurredAtMs: safeNumber(row.occurred_ms) };
  }

  /** The shop names the Administrator sees next to a request (the caller masks them). */
  async identities(context: TransactionContext, shopIds: readonly string[]): Promise<Map<string, { name: string; phone: string }>> {
    const result = await context.query<{ shop_id: string; name: string; phone: string }>(
      'SELECT shop_id::text AS shop_id, name, contact_phone_normalized AS phone FROM app.shops WHERE shop_id = ANY($1::uuid[])',
      [[...new Set(shopIds)]],
    );
    return new Map(result.rows.map((row) => [row.shop_id, { name: row.name, phone: row.phone }]));
  }

  async hasPayout(context: TransactionContext, withdrawalId: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.shop_wallet_withdrawal_payouts WHERE withdrawal_id = $1::uuid', [withdrawalId]);
    return result.rowCount === 1;
  }
}
