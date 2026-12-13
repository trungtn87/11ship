import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { complaintScopeSql } from '../../orders-delivery/feedback/complaint-repository';
import { FeedbackScope } from '../../orders-delivery/feedback/feedback-constants';
import { DISPATCH_ESCALATION_AFTER_MS } from '../../orders-delivery/orders/order-constants';
import { awaitingDispatchSql, DISPATCH_SINCE_SQL } from '../../orders-delivery/orders/order-dispatch-sql';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface QueueRecord {
  readonly key: string;
  readonly code: string | null;
  readonly status: string;
  readonly reason: string;
  readonly waitingSinceMs: number;
  readonly targetId: string | null;
  readonly subject: { readonly kind: 'shop' | 'driver'; readonly id: string } | null;
  readonly overdue: boolean | null;
  readonly detail: Readonly<Record<string, string | number | null>>;
}

const ms = (column: string): string => `(extract(epoch FROM ${column}) * 1000)::bigint::text`;

function whole(value: string | null | undefined): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return n;
}

@Injectable()
export class AdminActionQueueReader {
  async ordersAwaitingConfirmation(context: TransactionContext, limit: number): Promise<QueueRecord[]> {
    const result = await context.query<{ order_id: string; code: string; since: string }>(
      `SELECT o.order_id::text AS order_id, o.code, ${ms('o.created_at')} AS since
         FROM app.orders o WHERE o.status = 'PENDING_CONFIRMATION' ORDER BY o.created_at, o.order_id LIMIT $1::int`,
      [limit],
    );
    return result.rows.map((row) => ({ key: `order:${row.order_id}`, code: row.code, status: 'PENDING_CONFIRMATION', reason: 'ORDER_AWAITING_SHOP', waitingSinceMs: whole(row.since), targetId: null, subject: null, overdue: null, detail: { order_id: row.order_id } }));
  }

  async ordersAwaitingDispatch(context: TransactionContext, limit: number): Promise<QueueRecord[]> {
    const result = await context.query<{ order_id: string; code: string; since: string }>(
      `SELECT o.order_id::text AS order_id, o.code, ${ms(DISPATCH_SINCE_SQL)} AS since
         FROM app.orders o WHERE ${awaitingDispatchSql('$2')} ORDER BY ${DISPATCH_SINCE_SQL}, o.order_id LIMIT $1::int`,
      [limit, DISPATCH_ESCALATION_AFTER_MS],
    );
    return result.rows.map((row) => ({ key: `order:${row.order_id}`, code: row.code, status: 'PREPARING', reason: 'ORDER_AWAITING_DISPATCH', waitingSinceMs: whole(row.since), targetId: null, subject: null, overdue: null, detail: { order_id: row.order_id } }));
  }

  async orderCodes(context: TransactionContext, orderIds: readonly string[]): Promise<Map<string, string>> {
    if (orderIds.length === 0) {
      return new Map();
    }
    const result = await context.query<{ order_id: string; code: string }>('SELECT order_id::text AS order_id, code FROM app.orders WHERE order_id = ANY($1::uuid[])', [[...orderIds]]);
    return new Map(result.rows.map((row) => [row.order_id, row.code]));
  }

  async openIncidents(context: TransactionContext, deliveryIds: readonly string[]): Promise<Map<string, { sinceMs: number; goods: string; reason: string }>> {
    if (deliveryIds.length === 0) {
      return new Map();
    }
    const result = await context.query<{ delivery_id: string; since: string; goods: string; reason: string }>(
      `SELECT delivery_id::text AS delivery_id, ${ms('opened_at')} AS since, goods_condition AS goods, reason_code AS reason
         FROM app.delivery_incidents WHERE status = 'OPEN' AND delivery_id = ANY($1::uuid[])`,
      [[...deliveryIds]],
    );
    return new Map(result.rows.map((row) => [row.delivery_id, { sinceMs: whole(row.since), goods: row.goods, reason: row.reason }]));
  }

  async complaints(context: TransactionContext, limit: number, scope: FeedbackScope): Promise<QueueRecord[]> {
    const result = await context.query<{ complaint_id: string; code: string; status: string; awaiting_from: string | null; since: string; related_code: string; reconsider: string | null }>(
      `SELECT c.complaint_id::text AS complaint_id, c.code, c.status, c.awaiting_from, c.related_code, ${ms('c.created_at')} AS since, ${ms('r.requested_at')} AS reconsider
         FROM app.complaints c
         LEFT JOIN LATERAL (SELECT requested_at FROM app.complaint_reconsiderations q WHERE q.complaint_id = c.complaint_id AND q.status = 'PENDING' ORDER BY requested_at LIMIT 1) r ON true
        WHERE (c.status IN ('PENDING', 'IN_PROGRESS', 'AWAITING_INFO') OR r.requested_at IS NOT NULL) AND ${complaintScopeSql('c', 2, 3)}
        ORDER BY COALESCE(r.requested_at, c.created_at), c.complaint_id LIMIT $1::int`,
      [limit, scope.shop, scope.driver],
    );
    return result.rows.map((row) => {
      const open = row.status === 'PENDING' || row.status === 'IN_PROGRESS' || row.status === 'AWAITING_INFO';
      if (!open) {
        return { key: `complaint:${row.complaint_id}`, code: row.code, status: 'RECONSIDERATION_PENDING', reason: 'COMPLAINT_RECONSIDERATION', waitingSinceMs: whole(row.reconsider), targetId: null, subject: null, overdue: null, detail: { related_code: row.related_code } };
      }
      return {
        key: `complaint:${row.complaint_id}`,
        code: row.code,
        status: row.status,
        reason: row.status === 'AWAITING_INFO' ? `COMPLAINT_AWAITING_${row.awaiting_from ?? 'INFO'}` : 'COMPLAINT_OPEN',
        waitingSinceMs: whole(row.since),
        targetId: null,
        subject: null,
        overdue: null,
        detail: { related_code: row.related_code },
      };
    });
  }

  async pendingAdjustments(context: TransactionContext, limit: number, scope: FeedbackScope): Promise<QueueRecord[]> {
    const result = await context.query<{ adjustment_id: string; complaint_code: string | null; delivery_code: string | null; direction: string; amount: string; reason: string; since: string }>(
      `SELECT a.adjustment_id::text AS adjustment_id,
              CASE WHEN ${complaintScopeSql('c', 2, 3)} THEN c.code END AS complaint_code,
              CASE WHEN ${complaintScopeSql('c', 2, 3)} THEN d.code END AS delivery_code,
              a.direction, a.amount_vnd::text AS amount, a.pending_reason AS reason, ${ms('a.created_at')} AS since
         FROM app.complaint_adjustments a
         JOIN app.complaints c ON c.complaint_id = a.complaint_id
         JOIN app.deliveries d ON d.delivery_id = a.delivery_id
        WHERE a.status = 'PENDING_FINANCE' ORDER BY a.created_at, a.adjustment_id LIMIT $1::int`,
      [limit, scope.shop, scope.driver],
    );
    return result.rows.map((row) => ({
      key: `adjustment:${row.adjustment_id}`,
      code: row.complaint_code,
      status: 'PENDING_FINANCE',
      reason: `ADJUSTMENT_${row.reason}`,
      waitingSinceMs: whole(row.since),
      targetId: null,
      subject: null,
      overdue: null,
      detail: { delivery_code: row.delivery_code, direction: row.direction, amount_vnd: whole(row.amount) },
    }));
  }

  async pendingShopPayments(context: TransactionContext, limit: number): Promise<QueueRecord[]> {
    const result = await context.query<{ request_id: string; shop_id: string; amount: string; since: string; late: boolean }>(
      `SELECT r.request_id::text AS request_id, r.shop_id::text AS shop_id, r.amount_requested_vnd::text AS amount, ${ms('r.created_at')} AS since, (r.reminded_at IS NOT NULL) AS late
         FROM app.business_finance_requests r
        WHERE r.kind = 'SHOP_PAYMENT' AND r.state = 'PENDING' ORDER BY r.created_at, r.request_id LIMIT $1::int`,
      [limit],
    );
    return result.rows.map((row) => ({ key: `shop-payment:${row.request_id}`, code: '', status: 'PENDING', reason: 'SHOP_PAYMENT_AWAITING_CONFIRMATION', waitingSinceMs: whole(row.since), targetId: row.request_id, subject: { kind: 'shop', id: row.shop_id }, overdue: row.late, detail: { amount_vnd: whole(row.amount) } }));
  }

  async confirmedAwaitingGrant(context: TransactionContext, limit: number): Promise<QueueRecord[]> {
    const result = await context.query<{ request_id: string; shop_id: string; amount: string; since: string; payments: string }>(
      `SELECT x.request_id::text AS request_id, x.shop_id::text AS shop_id, x.amount::text AS amount, ${ms('x.since')} AS since, x.payments::text AS payments
         FROM (
           SELECT DISTINCT ON (r.shop_id) r.request_id, r.shop_id, COALESCE(r.actual_amount_vnd, r.amount_requested_vnd) AS amount,
                  min(r.resolved_at) OVER (PARTITION BY r.shop_id) AS since, count(*) OVER (PARTITION BY r.shop_id) AS payments
             FROM app.business_finance_requests r
            WHERE r.kind = 'SHOP_PAYMENT' AND r.state = 'CONFIRMED'
              AND NOT EXISTS (SELECT 1 FROM app.shop_entitlement_grants g WHERE g.shop_id = r.shop_id AND g.entitlement = 'MENU_EXPANDED' AND g.created_at >= r.resolved_at)
              AND COALESCE((SELECT g2.action FROM app.shop_entitlement_grants g2 WHERE g2.shop_id = r.shop_id AND g2.entitlement = 'MENU_EXPANDED' ORDER BY g2.seq DESC LIMIT 1), 'REVOKE') <> 'GRANT'
            ORDER BY r.shop_id, r.resolved_at DESC, r.request_id
         ) x
        ORDER BY x.since, x.shop_id LIMIT $1::int`,
      [limit],
    );
    return result.rows.map((row) => ({
      key: `shop-grant:${row.shop_id}`,
      code: '',
      status: 'CONFIRMED',
      reason: 'SHOP_PAYMENT_AWAITING_GRANT',
      waitingSinceMs: whole(row.since),
      targetId: row.request_id,
      subject: { kind: 'shop', id: row.shop_id },
      overdue: null,
      detail: { amount_vnd: whole(row.amount), confirmed_payments: whole(row.payments) },
    }));
  }
}
