import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ReportBasis } from '../../orders-delivery/delivery/delivery-report-reader';

const VN_TIME = `'YYYY-MM-DD HH24:MI:SS'`;
const VN_ZONE = `'Asia/Ho_Chi_Minh'`;
const inVn = (column: string): string => `to_char(${column} AT TIME ZONE ${VN_ZONE}, ${VN_TIME})`;
const between = (column: string, from: string, to: string): string => `${column} >= to_timestamp(${from}::bigint / 1000.0) AND ${column} < to_timestamp(${to}::bigint / 1000.0)`;

function whole(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return value;
}

const nullable = (raw: unknown): number | null => (raw === null || raw === undefined ? null : whole(raw));

export interface ShopOrderLine {
  readonly code: string;
  readonly createdAt: string;
  readonly endedAt: string | null;
  readonly status: string;
  readonly itemsVnd: number;
  readonly shipFeeVnd: number | null;
  readonly platformFeeVnd: number | null;
}

export interface ShopOrderTotals {
  readonly orders: number;
  readonly completed: number;
  readonly completedItemsVnd: number;
  readonly platformFeeVnd: number;
}

export interface ShopSettlementLine {
  readonly month: string;
  readonly accruedVnd: number;
  readonly arrearsInVnd: number;
  readonly fromMainVnd: number;
  readonly fromPromoVnd: number;
  readonly arrearsOutVnd: number;
  readonly settledAt: string;
}

export interface ShipperAssignmentLine {
  readonly assignmentId: string;
  readonly deliveryCode: string;
  readonly acceptedAt: string;
  readonly endedAt: string | null;
  readonly status: string;
  readonly feeVnd: number | null;
}

export interface ShipperTotals {
  readonly accepted: number;
  readonly completed: number;
  readonly completedFeeVnd: number;
}

@Injectable()
export class AccountReportReader {
  async shopArrears(context: TransactionContext, shopId: string): Promise<number | null> {
    const result = await context.query<{ arrears: string }>('SELECT arrears_vnd::text AS arrears FROM app.shop_wallets WHERE shop_id = $1::uuid', [shopId]);
    return nullable(result.rows[0]?.arrears);
  }

  async shopOrders(context: TransactionContext, shopId: string, basis: ReportBasis, fromMs: number, toMs: number, limit: number): Promise<ShopOrderLine[]> {
    const column = basis === 'created' ? 'o.created_at' : 'o.ended_at';
    const result = await context.query<Record<string, string | null>>(
      `SELECT o.code, ${inVn('o.created_at')} AS created, ${inVn('o.ended_at')} AS ended, o.status, o.items_total_vnd::text AS items,
              (SELECT sum(d.fee_vnd) FROM app.deliveries d WHERE d.order_id = o.order_id AND d.shop_id = o.shop_id AND d.state = 'completed')::text AS ship_fee,
              a.amount_vnd::text AS platform_fee
         FROM app.orders o LEFT JOIN app.shop_fee_accruals a ON a.order_id = o.order_id AND a.shop_id = o.shop_id
        WHERE o.shop_id = $1::uuid AND ${between(column, '$2', '$3')}
        ORDER BY ${column}, o.order_id LIMIT $4::int`,
      [shopId, fromMs, toMs, limit],
    );
    return result.rows.map((row) => ({ code: row.code as string, createdAt: row.created as string, endedAt: row.ended, status: row.status as string, itemsVnd: whole(row.items), shipFeeVnd: nullable(row.ship_fee), platformFeeVnd: nullable(row.platform_fee) }));
  }

  async shopOrderTotals(context: TransactionContext, shopId: string, basis: ReportBasis, fromMs: number, toMs: number): Promise<ShopOrderTotals> {
    const column = basis === 'created' ? 'o.created_at' : 'o.ended_at';
    const result = await context.query<Record<string, string>>(
      `SELECT count(*)::text AS orders, count(*) FILTER (WHERE o.status = 'COMPLETED')::text AS completed,
              COALESCE(sum(o.items_total_vnd) FILTER (WHERE o.status = 'COMPLETED'), 0)::text AS items, COALESCE(sum(a.amount_vnd), 0)::text AS platform_fee
         FROM app.orders o LEFT JOIN app.shop_fee_accruals a ON a.order_id = o.order_id AND a.shop_id = o.shop_id
        WHERE o.shop_id = $1::uuid AND ${between(column, '$2', '$3')}`,
      [shopId, fromMs, toMs],
    );
    const row = result.rows[0] as Record<string, string>;
    return { orders: whole(row.orders), completed: whole(row.completed), completedItemsVnd: whole(row.items), platformFeeVnd: whole(row.platform_fee) };
  }

  async shopSettlements(context: TransactionContext, shopId: string, fromMs: number, toMs: number, limit: number): Promise<ShopSettlementLine[]> {
    const result = await context.query<Record<string, string>>(
      `SELECT to_char(s.month_key, 'YYYY-MM') AS month, s.accrued_vnd::text AS accrued, s.arrears_in_vnd::text AS arrears_in, s.from_main_vnd::text AS from_main,
              s.from_promo_vnd::text AS from_promo, s.arrears_out_vnd::text AS arrears_out, ${inVn('s.settled_at')} AS settled
         FROM app.shop_wallet_settlements s
        WHERE s.shop_id = $1::uuid AND ${between('s.settled_at', '$2', '$3')}
        ORDER BY s.month_key, s.settlement_id LIMIT $4::int`,
      [shopId, fromMs, toMs, limit],
    );
    return result.rows.map((row) => ({ month: row.month as string, accruedVnd: whole(row.accrued), arrearsInVnd: whole(row.arrears_in), fromMainVnd: whole(row.from_main), fromPromoVnd: whole(row.from_promo), arrearsOutVnd: whole(row.arrears_out), settledAt: row.settled as string }));
  }

  async shipperAssignments(context: TransactionContext, driverId: string, fromMs: number, toMs: number, limit: number): Promise<ShipperAssignmentLine[]> {
    const result = await context.query<Record<string, string | null>>(
      `SELECT a.assignment_id::text AS assignment_id, d.code, ${inVn('a.accepted_at')} AS accepted, ${inVn('a.ended_at')} AS ended, a.status, d.fee_vnd::text AS fee
         FROM app.delivery_assignments a
         JOIN app.deliveries d ON d.delivery_id = a.delivery_id
        WHERE a.driver_id = $1::uuid AND ${between('a.accepted_at', '$2', '$3')}
        ORDER BY a.accepted_at, a.assignment_id LIMIT $4::int`,
      [driverId, fromMs, toMs, limit],
    );
    return result.rows.map((row) => ({ assignmentId: row.assignment_id as string, deliveryCode: row.code as string, acceptedAt: row.accepted as string, endedAt: row.ended, status: row.status as string, feeVnd: nullable(row.fee) }));
  }

  async shipperTotals(context: TransactionContext, driverId: string, fromMs: number, toMs: number): Promise<ShipperTotals> {
    const result = await context.query<Record<string, string>>(
      `SELECT count(*)::text AS accepted, count(*) FILTER (WHERE a.status = 'COMPLETED')::text AS completed,
              COALESCE(sum(d.fee_vnd) FILTER (WHERE a.status = 'COMPLETED'), 0)::text AS fee
         FROM app.delivery_assignments a
         JOIN app.deliveries d ON d.delivery_id = a.delivery_id
        WHERE a.driver_id = $1::uuid AND ${between('a.accepted_at', '$2', '$3')}`,
      [driverId, fromMs, toMs],
    );
    const row = result.rows[0] as Record<string, string>;
    return { accepted: whole(row.accepted), completed: whole(row.completed), completedFeeVnd: whole(row.fee) };
  }
}
