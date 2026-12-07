import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { FeeParameters, WalletFeeParametersRepository } from './wallet-fee-parameters-repository';
import { monthKeyOf, monthStartMs, previousMonthKey } from './wallet-month';

// The Shipper's monthly promotion (Owner decision 2026-12-06): one bucket per Shipper and Vietnam month, created lazily with the amount that is configured
// THEN (shipper_monthly_promo_vnd) plus the month's refund (section D), used only to pay a commission, never withdrawn, topped up or carried over (a new month
// has its own bucket). useForCommission runs inside the capture transaction under the DRIVER lock; the bucket row is locked FOR UPDATE, so two completions of one
// Shipper cannot spend the same promotion twice. It writes one driver_promo_usages row per assignment (the primary key makes a repeat impossible) and raises used_vnd.
//
// The refund (section D) is evaluated once per Shipper and month, at the first capture of that month: the month before it decides. It is recorded in
// shipper_promo_refunds whether or not it is granted, so a later capture of the same month reads the stored figure and never evaluates again.

const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;

function bigintOf(raw: unknown): bigint {
  if (typeof raw !== 'string' || !/^[0-9]{1,19}$/.test(raw)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return BigInt(raw);
}

@Injectable()
export class ShipperPromoService {
  constructor(private readonly parameters: WalletFeeParametersRepository) {}

  /** Takes up to `amountVnd` from the Shipper's bucket of the month of `nowMs` for `assignmentId` and returns what was taken (0n when nothing is available). */
  async useForCommission(context: TransactionContext, input: { readonly driverId: string; readonly assignmentId: string; readonly amountVnd: bigint; readonly nowMs: number }): Promise<bigint> {
    if (input.amountVnd <= 0n) {
      return 0n;
    }
    const month = monthKeyOf(input.nowMs);
    let bucket = await this.#lock(context, input.driverId, month);
    if (bucket === undefined) {
      const params = await this.parameters.feeParameters(context);
      const refund = await this.#refundFor(context, input.driverId, month, params);
      // The level of the month is FIXED into the bucket at the first capture of the month, even a level of zero (a bucket granted nothing): the Owner raising the
      // configured level in the middle of the month does not change a month whose level was already decided.
      const granted = params.shipperMonthlyPromoVnd + refund;
      await context.query(
        `INSERT INTO app.shipper_promo_buckets (driver_id, month_key, granted_vnd, used_vnd, version, created_at, updated_at)
         VALUES ($1::uuid, $2::date, $3::bigint, 0, 1, ${CLOCK}, ${CLOCK}) ON CONFLICT (driver_id, month_key) DO NOTHING`,
        [input.driverId, month, granted.toString()],
      );
      bucket = await this.#lock(context, input.driverId, month);
      if (bucket === undefined) {
        throw new TechnicalError('internal', 'Promotion bucket vanished');
      }
    }
    const remaining = bucket.granted - bucket.used;
    const taken = remaining < input.amountVnd ? remaining : input.amountVnd;
    if (taken <= 0n) {
      return 0n;
    }
    await context.query(
      `INSERT INTO app.driver_promo_usages (assignment_id, driver_id, month_key, amount_vnd, created_at) VALUES ($1::uuid, $2::uuid, $3::date, $4::bigint, ${CLOCK})`,
      [input.assignmentId, input.driverId, month, taken.toString()],
    );
    const updated = await context.query(
      `UPDATE app.shipper_promo_buckets SET used_vnd = used_vnd + $3::bigint, version = version + 1, updated_at = ${CLOCK}
        WHERE driver_id = $1::uuid AND month_key = $2::date AND version = $4::bigint`,
      [input.driverId, month, taken.toString(), bucket.version.toString()],
    );
    if (updated.rowCount !== 1) {
      throw new TechnicalError('internal', 'Promotion bucket changed under its lock');
    }
    return taken;
  }

  /**
   * The refund of `month` (Owner decision section D), from the month before it. Returns the stored figure: the row is written once (the first evaluation wins),
   * and the formula is checked again by the database. The commission counted is what the MAIN wallet debited then (a promotion-covered part is not a debit).
   */
  async #refundFor(context: TransactionContext, driverId: string, month: string, params: FeeParameters): Promise<bigint> {
    const sourceMonth = previousMonthKey(month);
    const from = new Date(monthStartMs(sourceMonth)).toISOString();
    const to = new Date(monthStartMs(month)).toISOString();
    const stats = await context.query<{ orders: string; commission: string }>(
      `SELECT (SELECT COUNT(*) FROM app.delivery_assignments a
                WHERE a.driver_id = $1::uuid AND a.status = 'COMPLETED' AND a.ended_at >= $2::timestamptz AND a.ended_at < $3::timestamptz)::text AS orders,
              (SELECT COALESCE(SUM(-l.delta_vnd), 0) FROM app.wallet_ledger_entries l JOIN app.driver_wallets w ON w.wallet_id = l.wallet_id
                WHERE w.driver_id = $1::uuid AND l.entry_kind = 'COMMISSION_DEBIT' AND l.created_at >= $2::timestamptz AND l.created_at < $3::timestamptz)::text AS commission`,
      [driverId, from, to],
    );
    const row = stats.rows[0];
    if (row === undefined) {
      throw new TechnicalError('internal', 'Refund statistics are missing');
    }
    const completedOrders = bigintOf(row.orders);
    const commission = bigintOf(row.commission);
    const eligible = completedOrders >= params.shipperPromoRefundMinOrders;
    const refund = eligible ? (commission * params.shipperPromoRefundPercent) / 100n : 0n;
    await context.query(
      `INSERT INTO app.shipper_promo_refunds (driver_id, month_key, source_month_key, completed_orders, commission_from_wallet_vnd, min_orders, percent_applied, eligible, refund_vnd, created_at)
       VALUES ($1::uuid, $2::date, $3::date, $4::bigint, $5::bigint, $6::bigint, $7::bigint, $8::boolean, $9::bigint, ${CLOCK})
       ON CONFLICT (driver_id, month_key) DO NOTHING`,
      [driverId, month, sourceMonth, completedOrders.toString(), commission.toString(), params.shipperPromoRefundMinOrders.toString(), params.shipperPromoRefundPercent.toString(), eligible, refund.toString()],
    );
    const stored = await context.query<{ refund_vnd: string }>(
      `SELECT refund_vnd::text AS refund_vnd FROM app.shipper_promo_refunds WHERE driver_id = $1::uuid AND month_key = $2::date`,
      [driverId, month],
    );
    const storedRow = stored.rows[0];
    if (storedRow === undefined) {
      throw new TechnicalError('internal', 'Refund record vanished');
    }
    return bigintOf(storedRow.refund_vnd);
  }

  async #lock(context: TransactionContext, driverId: string, month: string): Promise<{ granted: bigint; used: bigint; version: bigint } | undefined> {
    const result = await context.query<{ granted_vnd: string; used_vnd: string; version: string }>(
      `SELECT granted_vnd::text AS granted_vnd, used_vnd::text AS used_vnd, version::text AS version FROM app.shipper_promo_buckets WHERE driver_id = $1::uuid AND month_key = $2::date FOR UPDATE`,
      [driverId, month],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { granted: bigintOf(row.granted_vnd), used: bigintOf(row.used_vnd), version: bigintOf(row.version) };
  }
}
