import { WALLET_REPORT_CTES } from '../../finance/wallet/wallet-report-ctes';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const TRADES = `
  WITH RECURSIVE attempts AS (
    SELECT delivery_id AS root, delivery_id, source, state, goods_value_vnd, 0 AS depth
    FROM app.deliveries
    WHERE source IN ('DIRECT', 'CUSTOMER') AND previous_delivery_id IS NULL
      AND created_at >= $1 AND created_at < $2
    UNION ALL
    SELECT a.root, d.delivery_id, a.source, d.state, a.goods_value_vnd, a.depth + 1
    FROM attempts a JOIN app.deliveries d ON d.previous_delivery_id = a.delivery_id
  ), latest AS (
    SELECT DISTINCT ON (root) source, state, goods_value_vnd FROM attempts ORDER BY root, depth DESC, delivery_id
  ), trades AS (
    SELECT 'ORDER' AS source, lower(status) AS state, items_total_vnd AS goods FROM app.orders WHERE created_at >= $1 AND created_at < $2
    UNION ALL SELECT source, state, goods_value_vnd FROM latest
  ), activity AS (
    SELECT count(*)::text AS created,
      coalesce(sum(goods) FILTER (WHERE source IN ('ORDER','DIRECT')),0)::text AS created_goods,
      count(*) FILTER (WHERE source = 'ORDER')::text AS food,
      count(*) FILTER (WHERE source = 'DIRECT')::text AS direct,
      count(*) FILTER (WHERE source = 'CUSTOMER')::text AS courier,
      count(*) FILTER (WHERE state = 'completed')::text AS completed,
      count(*) FILTER (WHERE state IN ('cancelled_by_customer','cancelled_by_merchant','cancelled_by_shop','cancelled_by_system'))::text AS cancelled,
      count(*) FILTER (WHERE state IN ('failed','not_completed','rejected_by_shop'))::text AS failed
    FROM trades
  ), sales AS (
    SELECT count(*)::text AS sales_count, coalesce(sum(items_total_vnd),0)::text AS gmv
    FROM app.orders WHERE status = 'COMPLETED' AND ended_at >= $1 AND ended_at < $2
  ), handovers AS (
    SELECT d.delivery_id, d.source, d.shop_id, d.goods_value_vnd, d.paid_vnd, d.cod_vnd, d.fee_vnd
    FROM app.deliveries d WHERE d.state = 'completed' AND d.ended_at >= $1 AND d.ended_at < $2
  ), partners AS (
    SELECT count(DISTINCT shop_id)::text AS shops FROM (
      SELECT shop_id FROM app.orders WHERE status = 'COMPLETED' AND ended_at >= $1 AND ended_at < $2
      UNION ALL SELECT shop_id FROM handovers WHERE source = 'DIRECT'
    ) AS active
  ), delivery AS (
    SELECT count(*)::text AS delivered,
      coalesce(sum(goods_value_vnd) FILTER (WHERE source = 'DIRECT'),0)::text AS direct_goods,
      coalesce(sum(goods_value_vnd) FILTER (WHERE source = 'CUSTOMER'),0)::text AS declared_goods,
      coalesce(sum(CASE WHEN source = 'CUSTOMER' THEN cod_vnd ELSE goods_value_vnd - paid_vnd END),0)::text AS cod,
      coalesce(sum(fee_vnd),0)::text AS delivery_fees,
      count(*) FILTER (WHERE fee_vnd IS NULL)::text AS unpriced
    FROM handovers
  ), claims AS (
    SELECT count(*)::text AS complaints FROM app.complaints WHERE created_at >= $1 AND created_at < $2
  ), corrections AS (
    SELECT count(*) FILTER (WHERE status = 'PENDING_FINANCE')::text AS pending_adjustments,
      coalesce(sum(amount_vnd) FILTER (WHERE direction = 'REFUND_TO_SHIPPER' AND status = 'EXECUTED'),0)::text AS driver_refunds
    FROM app.complaint_adjustments WHERE kind = 'COMMISSION' AND created_at >= $1 AND created_at < $2
  )`;

export async function readFigures(context: TransactionContext, from: number, until: number) {
  const result = await context.query<Record<string, string>>(
    TRADES + WALLET_REPORT_CTES + `
    SELECT * FROM activity CROSS JOIN sales CROSS JOIN partners CROSS JOIN delivery CROSS JOIN earnings
      CROSS JOIN claims CROSS JOIN corrections CROSS JOIN fees CROSS JOIN settlements CROSS JOIN wallets
      CROSS JOIN bank CROSS JOIN exceptions`, [new Date(from), new Date(until)]);
  return result.rows[0]!;
}
