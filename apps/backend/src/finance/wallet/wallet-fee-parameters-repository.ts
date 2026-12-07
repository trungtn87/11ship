import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TechnicalError } from '../../platform/common/app-errors';

function amountOf(raw: unknown): bigint {
  if (typeof raw !== 'string' || !/^[0-9]{1,19}$/.test(raw)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return BigInt(raw);
}

/** The six amounts as the money paths use them (bigint). */
export interface FeeParameters {
  readonly shipperMonthlyPromoVnd: bigint;
  readonly shopMonthlyPromoVnd: bigint;
  readonly shopFeePerOrderVnd: bigint;
  readonly shopTopupMinVnd: bigint;
  /** Owner 2026-12-07: the least a shop may withdraw in one request (default 50.000). */
  readonly shopWithdrawalMinVnd: bigint;
  /** Owner decision section D: the Shipper refund needs at least this many completed deliveries in the month before. */
  readonly shipperPromoRefundMinOrders: bigint;
  /** Owner decision section D: the percentage of the commission paid from the main wallet that is refunded as promotion (0 to 100). */
  readonly shipperPromoRefundPercent: bigint;
}

// SQL of app.wallet_fee_parameters (Web Admin "Tham số hệ thống", Owner decision 2026-12-06) and its append-only change log. Amounts are whole VND.

export const WALLET_FEE_PARAMETER_KEYS = [
  'shipper_monthly_promo_vnd',
  'shop_monthly_promo_vnd',
  'shop_fee_per_order_vnd',
  'shop_topup_min_vnd',
  'shipper_promo_refund_min_orders',
  'shipper_promo_refund_percent',
  'shop_withdrawal_min_vnd',
] as const;
export type WalletFeeParameterKey = (typeof WALLET_FEE_PARAMETER_KEYS)[number];
export const WALLET_FEE_PARAMETER_MAX_VND = 1_000_000_000;

export interface WalletFeeParameter {
  readonly key: WalletFeeParameterKey;
  readonly valueVnd: number;
  readonly version: number;
  readonly updatedAtMs: number;
}

export interface WalletFeeParameterChange {
  readonly changeId: string;
  readonly key: WalletFeeParameterKey;
  readonly oldValue: number;
  readonly newValue: number;
  readonly changedBy: string;
  readonly changedAtMs: number;
}

interface Raw {
  param_key: WalletFeeParameterKey;
  int_value: string;
  version: string;
  updated_ms: string;
}
const COLUMNS = `param_key, int_value::text AS int_value, version::text AS version, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms`;
const toParameter = (row: Raw): WalletFeeParameter => ({ key: row.param_key, valueVnd: Number(amountOf(row.int_value)), version: Number(amountOf(row.version)), updatedAtMs: Number(amountOf(row.updated_ms)) });

@Injectable()
export class WalletFeeParametersRepository {
  /** The current amounts, read from the database on every call (no cache): a change applies to the next order or the next month grant. */
  async feeParameters(context: TransactionContext): Promise<FeeParameters> {
    const result = await context.query<{ param_key: string; int_value: string }>('SELECT param_key, int_value::text AS int_value FROM app.wallet_fee_parameters');
    const byKey = new Map(result.rows.map((row) => [row.param_key, amountOf(row.int_value)]));
    const need = (key: string): bigint => {
      const value = byKey.get(key);
      if (value === undefined) {
        throw new TechnicalError('internal', 'Wallet fee parameters are missing');
      }
      return value;
    };
    return {
      shipperMonthlyPromoVnd: need('shipper_monthly_promo_vnd'),
      shopMonthlyPromoVnd: need('shop_monthly_promo_vnd'),
      shopFeePerOrderVnd: need('shop_fee_per_order_vnd'),
      shopTopupMinVnd: need('shop_topup_min_vnd'),
      shopWithdrawalMinVnd: need('shop_withdrawal_min_vnd'),
      shipperPromoRefundMinOrders: need('shipper_promo_refund_min_orders'),
      shipperPromoRefundPercent: need('shipper_promo_refund_percent'),
    };
  }

  async readAll(context: TransactionContext): Promise<WalletFeeParameter[]> {
    return (await context.query<Raw>(`SELECT ${COLUMNS} FROM app.wallet_fee_parameters ORDER BY param_key`)).rows.map(toParameter);
  }

  async lockAll(context: TransactionContext): Promise<WalletFeeParameter[]> {
    return (await context.query<Raw>(`SELECT ${COLUMNS} FROM app.wallet_fee_parameters ORDER BY param_key FOR UPDATE`)).rows.map(toParameter);
  }

  async write(context: TransactionContext, key: WalletFeeParameterKey, valueVnd: number, actorUserId: string): Promise<void> {
    await context.query(
      `UPDATE app.wallet_fee_parameters SET int_value = $2::bigint, version = version + 1, updated_by = $3::uuid, updated_at = date_trunc('milliseconds', clock_timestamp()) WHERE param_key = $1`,
      [key, valueVnd, actorUserId],
    );
  }

  async appendChange(context: TransactionContext, input: { changeId: string; key: WalletFeeParameterKey; oldValue: number; newValue: number; actorUserId: string; requestId: string | undefined }): Promise<void> {
    await context.query(
      `INSERT INTO app.wallet_fee_parameter_changes (change_id, param_key, old_value, new_value, changed_by, changed_at, request_id)
       VALUES ($1::uuid, $2, $3::bigint, $4::bigint, $5::uuid, date_trunc('milliseconds', clock_timestamp()), $6::uuid)`,
      [input.changeId, input.key, input.oldValue, input.newValue, input.actorUserId, input.requestId ?? null],
    );
  }

  async recentChanges(context: TransactionContext, limit: number): Promise<WalletFeeParameterChange[]> {
    const result = await context.query<{ change_id: string; param_key: WalletFeeParameterKey; old_value: string; new_value: string; changed_by: string; changed_ms: string }>(
      `SELECT change_id::text AS change_id, param_key, old_value::text AS old_value, new_value::text AS new_value, changed_by::text AS changed_by,
              (extract(epoch FROM changed_at) * 1000)::bigint::text AS changed_ms
         FROM app.wallet_fee_parameter_changes ORDER BY changed_at DESC, change_id LIMIT $1::int`,
      [limit],
    );
    return result.rows.map((row) => ({ changeId: row.change_id, key: row.param_key, oldValue: Number(amountOf(row.old_value)), newValue: Number(amountOf(row.new_value)), changedBy: row.changed_by, changedAtMs: Number(amountOf(row.changed_ms)) }));
  }
}
