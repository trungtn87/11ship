import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { BANK_CLAIM_CONFLICT_MESSAGE } from '../wallet/bank-claim';

// SQL of the shop wallet (Owner decision 2026-12-06): the wallet, its ledger, the fee accruals, the monthly settlements, the shop's promotion bucket, the top-up
// requests and the confirmed topups, and the four fee parameters. Every amount travels as text and is parsed to bigint; nothing here opens a transaction.
// The callers (ShopWalletService) take the locks: the shop wallet row is the LAST lock of every path (after the order, after the shop), so it cannot deadlock.

const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;

export function amountOf(raw: unknown): bigint {
  if (typeof raw !== 'string' || !/^[0-9]{1,19}$/.test(raw)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return BigInt(raw);
}

export interface ShopWalletRow {
  readonly walletId: string;
  readonly shopId: string;
  readonly balanceVnd: bigint;
  readonly arrearsVnd: bigint;
  readonly version: bigint;
}

export interface PromoBucketRow {
  readonly grantedVnd: bigint;
  readonly usedVnd: bigint;
  readonly version: bigint;
}

export interface TopupRequestRow {
  readonly requestId: string;
  readonly walletId: string;
  readonly shopId: string;
  readonly amountRequestedVnd: bigint;
  readonly state: 'PENDING' | 'CONFIRMED';
  readonly version: bigint;
  readonly transferCode: string;
  readonly createdAtMs: number;
}

interface RawWallet {
  wallet_id: string;
  shop_id: string;
  balance_vnd: string;
  arrears_vnd: string;
  version: string;
}
const WALLET_COLUMNS = `wallet_id::text AS wallet_id, shop_id::text AS shop_id, balance_vnd::text AS balance_vnd, arrears_vnd::text AS arrears_vnd, version::text AS version`;
const toWallet = (row: RawWallet): ShopWalletRow => ({ walletId: row.wallet_id, shopId: row.shop_id, balanceVnd: amountOf(row.balance_vnd), arrearsVnd: amountOf(row.arrears_vnd), version: amountOf(row.version) });

interface RawRequest {
  request_id: string;
  wallet_id: string;
  shop_id: string;
  amount_requested_vnd: string;
  state: 'PENDING' | 'CONFIRMED';
  version: string;
  transfer_code_key: string;
  created_ms: string;
}
const REQUEST_COLUMNS = `request_id::text AS request_id, wallet_id::text AS wallet_id, shop_id::text AS shop_id, amount_requested_vnd::text AS amount_requested_vnd, state, version::text AS version, transfer_code_key,
  (extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms`;
const toRequest = (row: RawRequest): TopupRequestRow => ({
  requestId: row.request_id,
  walletId: row.wallet_id,
  shopId: row.shop_id,
  amountRequestedVnd: amountOf(row.amount_requested_vnd),
  state: row.state,
  version: amountOf(row.version),
  transferCode: row.transfer_code_key,
  createdAtMs: Number(amountOf(row.created_ms)),
});

@Injectable()
export class ShopWalletRepository {
  // ---- the wallet ------------------------------------------------------------------------------------------------------------
  /** Creates the wallet at zero when the shop has none (a repeat or a race inserts nothing). */
  async ensureWallet(context: TransactionContext, shopId: string): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_wallets (wallet_id, shop_id, balance_vnd, arrears_vnd, version, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 0, 0, 1, ${CLOCK}, ${CLOCK}) ON CONFLICT (shop_id) DO NOTHING`,
      [randomUUID(), shopId],
    );
  }

  async lockByShop(context: TransactionContext, shopId: string): Promise<ShopWalletRow | undefined> {
    const result = await context.query<RawWallet>(`SELECT ${WALLET_COLUMNS} FROM app.shop_wallets WHERE shop_id = $1::uuid FOR UPDATE`, [shopId]);
    return result.rows[0] === undefined ? undefined : toWallet(result.rows[0]);
  }

  async lockById(context: TransactionContext, walletId: string): Promise<ShopWalletRow | undefined> {
    const result = await context.query<RawWallet>(`SELECT ${WALLET_COLUMNS} FROM app.shop_wallets WHERE wallet_id = $1::uuid FOR UPDATE`, [walletId]);
    return result.rows[0] === undefined ? undefined : toWallet(result.rows[0]);
  }

  async lastLedger(context: TransactionContext, walletId: string): Promise<{ sequenceNo: bigint; balanceAfterVnd: bigint } | undefined> {
    const result = await context.query<{ sequence_no: string; balance_after_vnd: string }>(
      // ORDER BY the bigint COLUMN (table-qualified): an output alias of the same name is the text cast, and "9" sorts after "10".
      'SELECT l.sequence_no::text AS sequence_no, l.balance_after_vnd::text AS balance_after_vnd FROM app.shop_wallet_ledger_entries l WHERE l.wallet_id = $1::uuid ORDER BY l.sequence_no DESC LIMIT 1',
      [walletId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { sequenceNo: amountOf(row.sequence_no), balanceAfterVnd: amountOf(row.balance_after_vnd) };
  }

  /** Moves balance and arrears to their new values at the version read under the lock. */
  async updateWallet(context: TransactionContext, wallet: ShopWalletRow, balanceVnd: bigint, arrearsVnd: bigint): Promise<ShopWalletRow> {
    const result = await context.query(
      `UPDATE app.shop_wallets SET balance_vnd = $3::bigint, arrears_vnd = $4::bigint, version = version + 1, updated_at = ${CLOCK} WHERE wallet_id = $1::uuid AND version = $2::bigint`,
      [wallet.walletId, wallet.version.toString(), balanceVnd.toString(), arrearsVnd.toString()],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Shop wallet changed under its lock');
    }
    return { ...wallet, balanceVnd, arrearsVnd, version: wallet.version + 1n };
  }

  async insertLedger(context: TransactionContext, input: { walletId: string; sequenceNo: bigint; kind: 'TOPUP' | 'MONTH_DEBIT' | 'WITHDRAW_DEBIT' | 'WITHDRAW_REFUND'; deltaVnd: bigint; balanceAfterVnd: bigint; topupId: string | null; settlementId: string | null; withdrawalId?: string | null }): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, topup_id, settlement_id, withdrawal_id)
       VALUES ($1::uuid, $2::uuid, $3::bigint, $4, $5::bigint, $6::bigint, ${CLOCK}, $7::uuid, $8::uuid, $9::uuid)`,
      [randomUUID(), input.walletId, input.sequenceNo.toString(), input.kind, input.deltaVnd.toString(), input.balanceAfterVnd.toString(), input.topupId, input.settlementId, input.withdrawalId ?? null],
    );
  }

  // ---- fees and settlements --------------------------------------------------------------------------------------------------
  /** One fee per order: false when the order already has its fee (a repeat). */
  async insertAccrual(context: TransactionContext, input: { walletId: string; shopId: string; orderId: string; monthKey: string; amountVnd: bigint }): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.shop_fee_accruals (accrual_id, wallet_id, shop_id, order_id, month_key, amount_vnd, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::date, $6::bigint, ${CLOCK}) ON CONFLICT (order_id) DO NOTHING`,
      [randomUUID(), input.walletId, input.shopId, input.orderId, input.monthKey, input.amountVnd.toString()],
    );
    return result.rowCount === 1;
  }

  async accruedInMonth(context: TransactionContext, walletId: string, monthKey: string): Promise<bigint> {
    const result = await context.query<{ total: string }>('SELECT COALESCE(sum(amount_vnd), 0)::text AS total FROM app.shop_fee_accruals WHERE wallet_id = $1::uuid AND month_key = $2::date', [walletId, monthKey]);
    return amountOf(result.rows[0]?.total);
  }

  /** The closed months (before `currentMonth`) that have fees and no settlement yet, oldest first. */
  async unsettledMonths(context: TransactionContext, walletId: string, currentMonth: string): Promise<string[]> {
    const result = await context.query<{ month_key: string }>(
      `SELECT DISTINCT a.month_key::text AS month_key FROM app.shop_fee_accruals a
        WHERE a.wallet_id = $1::uuid AND a.month_key < $2::date
          AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_settlements s WHERE s.wallet_id = a.wallet_id AND s.month_key = a.month_key)
        ORDER BY 1`,
      [walletId, currentMonth],
    );
    return result.rows.map((row) => row.month_key);
  }

  async hasSettlement(context: TransactionContext, walletId: string, monthKey: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.shop_wallet_settlements WHERE wallet_id = $1::uuid AND month_key = $2::date', [walletId, monthKey]);
    return result.rows.length > 0;
  }

  async insertSettlement(
    context: TransactionContext,
    input: { settlementId: string; walletId: string; shopId: string; monthKey: string; accruedVnd: bigint; arrearsInVnd: bigint; fromMainVnd: bigint; fromPromoVnd: bigint; arrearsOutVnd: bigint },
  ): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_wallet_settlements (settlement_id, wallet_id, shop_id, month_key, accrued_vnd, arrears_in_vnd, from_main_vnd, from_promo_vnd, arrears_out_vnd, settled_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::date, $5::bigint, $6::bigint, $7::bigint, $8::bigint, $9::bigint, ${CLOCK})`,
      [input.settlementId, input.walletId, input.shopId, input.monthKey, input.accruedVnd.toString(), input.arrearsInVnd.toString(), input.fromMainVnd.toString(), input.fromPromoVnd.toString(), input.arrearsOutVnd.toString()],
    );
  }

  // ---- the shop's promotion bucket -------------------------------------------------------------------------------------------
  async lockBucket(context: TransactionContext, shopId: string, monthKey: string): Promise<PromoBucketRow | undefined> {
    const result = await context.query<{ granted_vnd: string; used_vnd: string; version: string }>(
      'SELECT granted_vnd::text AS granted_vnd, used_vnd::text AS used_vnd, version::text AS version FROM app.shop_promo_buckets WHERE shop_id = $1::uuid AND month_key = $2::date FOR UPDATE',
      [shopId, monthKey],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { grantedVnd: amountOf(row.granted_vnd), usedVnd: amountOf(row.used_vnd), version: amountOf(row.version) };
  }

  async insertBucket(context: TransactionContext, shopId: string, monthKey: string, grantedVnd: bigint): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_promo_buckets (shop_id, month_key, granted_vnd, used_vnd, version, created_at, updated_at)
       VALUES ($1::uuid, $2::date, $3::bigint, 0, 1, ${CLOCK}, ${CLOCK}) ON CONFLICT (shop_id, month_key) DO NOTHING`,
      [shopId, monthKey, grantedVnd.toString()],
    );
  }

  async useBucket(context: TransactionContext, shopId: string, monthKey: string, bucket: PromoBucketRow, takenVnd: bigint): Promise<void> {
    const result = await context.query(
      `UPDATE app.shop_promo_buckets SET used_vnd = used_vnd + $3::bigint, version = version + 1, updated_at = ${CLOCK} WHERE shop_id = $1::uuid AND month_key = $2::date AND version = $4::bigint`,
      [shopId, monthKey, takenVnd.toString(), bucket.version.toString()],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Shop promotion bucket changed under its lock');
    }
  }

  // ---- top-up requests and topups --------------------------------------------------------------------------------------------
  async transferCodeTaken(context: TransactionContext, code: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.shop_wallet_topup_requests WHERE transfer_code_key = $1', [code]);
    return result.rows.length > 0;
  }

  async insertRequest(context: TransactionContext, input: { requestId: string; wallet: ShopWalletRow; amountVnd: bigint; userId: string }): Promise<TopupRequestRow> {
    const result = await context.query<RawRequest>(
      `INSERT INTO app.shop_wallet_topup_requests (request_id, wallet_id, shop_id, amount_requested_vnd, state, created_by_user_id, version, created_at, updated_at, resolved_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::bigint, 'PENDING', $5::uuid, 1, ${CLOCK}, ${CLOCK}, NULL) RETURNING ${REQUEST_COLUMNS}`,
      [input.requestId, input.wallet.walletId, input.wallet.shopId, input.amountVnd.toString(), input.userId],
    );
    return toRequest(result.rows[0]!);
  }

  async listRequests(context: TransactionContext, shopId: string, limit: number): Promise<TopupRequestRow[]> {
    const result = await context.query<RawRequest>(`SELECT ${REQUEST_COLUMNS} FROM app.shop_wallet_topup_requests WHERE shop_id = $1::uuid ORDER BY created_at DESC, request_id LIMIT $2::int`, [shopId, limit]);
    return result.rows.map(toRequest);
  }

  async findRequestOfShop(context: TransactionContext, shopId: string, requestId: string): Promise<TopupRequestRow | undefined> {
    const result = await context.query<RawRequest>(`SELECT ${REQUEST_COLUMNS} FROM app.shop_wallet_topup_requests WHERE shop_id = $1::uuid AND request_id = $2::uuid`, [shopId, requestId]);
    return result.rows[0] === undefined ? undefined : toRequest(result.rows[0]);
  }

  /** The request that owns this NAP transfer code (no lock): the automatic bank matching finds a request by its code alone. */
  async findRequestByCode(context: TransactionContext, code: string): Promise<TopupRequestRow | undefined> {
    const result = await context.query<RawRequest>(`SELECT ${REQUEST_COLUMNS} FROM app.shop_wallet_topup_requests WHERE transfer_code_key = $1`, [code]);
    return result.rows[0] === undefined ? undefined : toRequest(result.rows[0]);
  }

  async lockRequest(context: TransactionContext, requestId: string): Promise<TopupRequestRow | undefined> {
    const result = await context.query<RawRequest>(`SELECT ${REQUEST_COLUMNS} FROM app.shop_wallet_topup_requests WHERE request_id = $1::uuid FOR UPDATE`, [requestId]);
    return result.rows[0] === undefined ? undefined : toRequest(result.rows[0]);
  }

  async confirmRequest(context: TransactionContext, request: TopupRequestRow): Promise<void> {
    const result = await context.query(
      `UPDATE app.shop_wallet_topup_requests SET state = 'CONFIRMED', version = version + 1, updated_at = ${CLOCK}, resolved_at = ${CLOCK} WHERE request_id = $1::uuid AND state = 'PENDING' AND version = $2::bigint`,
      [request.requestId, request.version.toString()],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Shop top-up request changed under its lock');
    }
  }

  /** True when this bank transaction was already credited to a shop wallet. */
  async topupExists(context: TransactionContext, bankId: string, systemAccountId: string, canonicalTransactionId: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.shop_wallet_topups WHERE bank_id = $1 AND system_account_id = $2::uuid AND canonical_transaction_id = $3', [bankId, systemAccountId, canonicalTransactionId]);
    return result.rows.length > 0;
  }

  async requestIdOfTopup(context: TransactionContext, bankId: string, systemAccountId: string, canonicalTransactionId: string): Promise<string | undefined> {
    const result = await context.query<{ request_id: string }>(
      'SELECT request_id::text AS request_id FROM app.shop_wallet_topups WHERE bank_id = $1 AND system_account_id = $2::uuid AND canonical_transaction_id = $3',
      [bankId, systemAccountId, canonicalTransactionId],
    );
    return result.rows[0]?.request_id;
  }

  async insertTopup(
    context: TransactionContext,
    input: { topupId: string; walletId: string; requestId: string; bankId: string; systemAccountId: string; canonicalTransactionId: string; amountVnd: bigint; receivedAtIso: string },
  ): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.shop_wallet_topups (topup_id, wallet_id, request_id, bank_id, system_account_id, canonical_transaction_id, actual_amount_vnd, received_at, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6, $7::bigint, $8::timestamptz, ${CLOCK}) ON CONFLICT (bank_id, system_account_id, canonical_transaction_id) DO NOTHING`,
      [input.topupId, input.walletId, input.requestId, input.bankId, input.systemAccountId, input.canonicalTransactionId, input.amountVnd.toString(), input.receivedAtIso],
      // A transfer that a Shipper record claimed in the meantime raises the claim's unique violation: recovered here as "already recorded" (false), the transaction goes on.
      { recoverUniqueConstraint: 'shop_wallet_topups_identity_uq', recoverUniqueMessage: BANK_CLAIM_CONFLICT_MESSAGE },
    );
    return result.rowCount === 1;
  }
}
