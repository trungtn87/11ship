import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { Period } from '../../admin/admin-m12/vietnam-time';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TechnicalError } from '../../platform/common/app-errors';
import { complaintScopeSql } from '../feedback/complaint-repository';
const safe=(v:string):number=>{const n=Number(v);if(!Number.isSafeInteger(n))throw new TechnicalError('internal','Aggregate exceeds safe integer');return n;};
@Injectable()
export class BusinessTradeReader {
  async timeline(c: TransactionContext, period: Period): Promise<JsonObject[]> {
    const result = await c.query<{ day: string; completed: number; cancelled: number; active: number; other: number }>(`
      WITH RECURSIVE calls AS (
        SELECT delivery_id AS root, delivery_id, created_at AS started, state, 0 AS depth
        FROM app.deliveries d WHERE source IN ('DIRECT','CUSTOMER','MARKET') AND (previous_delivery_id IS NULL OR
          (source='MARKET' AND NOT EXISTS (SELECT 1 FROM app.deliveries prev WHERE prev.delivery_id=d.previous_delivery_id
            AND prev.created_at >= $1::timestamptz AND prev.created_at < $2::timestamptz)))
          AND created_at >= $1::timestamptz AND created_at < $2::timestamptz
        UNION ALL
        SELECT calls.root, next.delivery_id, calls.started, next.state, calls.depth + 1
        FROM calls JOIN app.deliveries next ON next.previous_delivery_id=calls.delivery_id
      ), latest AS (
        SELECT DISTINCT ON (root) started, state FROM calls ORDER BY root, depth DESC, delivery_id
      ), trades AS (
        SELECT created_at, lower(status) AS state FROM app.orders
        WHERE created_at >= $1::timestamptz AND created_at < $2::timestamptz
        UNION ALL SELECT started, state FROM latest
      ), outcomes AS (
        SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
          CASE WHEN state='completed' THEN 'completed'
               WHEN state IN ('cancelled_by_customer','cancelled_by_shop','cancelled_by_merchant','cancelled_by_system') THEN 'cancelled'
               WHEN state IN ('pending_confirmation','preparing','waiting_driver','accepted','location_confirmed','picked_up','delivering') THEN 'active'
               ELSE 'other' END AS outcome FROM trades
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
        count(*) FILTER (WHERE outcome='completed')::int AS completed,
        count(*) FILTER (WHERE outcome='cancelled')::int AS cancelled,
        count(*) FILTER (WHERE outcome='active')::int AS active,
        count(*) FILTER (WHERE outcome='other')::int AS other
      FROM generate_series($3::date::timestamp,$4::date::timestamp,interval '1 day') AS d(day)
      LEFT JOIN outcomes ON outcomes.day=d.day
      GROUP BY d.day ORDER BY d.day`, [new Date(period.fromMs), new Date(period.toMs), period.fromDay, period.toDay]);
    return result.rows.map(row => ({ ...row }));
  }

  async summary(c:TransactionContext,p:Period,money:boolean,complaintScope:{readonly shop:boolean;readonly driver:boolean}):Promise<JsonObject> {
    const rows=(await c.query<Record<string,string>>(`WITH trades AS (
      SELECT o.order_id AS id,o.shop_id,o.items_total_vnd AS goods FROM app.orders o
        WHERE o.created_at>=to_timestamp($1::bigint/1000.0) AND o.created_at<to_timestamp($2::bigint/1000.0)
      UNION ALL
      SELECT d.delivery_id,d.shop_id,d.goods_value_vnd FROM app.deliveries d WHERE d.source IN ('DIRECT','CUSTOMER','MARKET') AND (d.previous_delivery_id IS NULL OR
        (d.source='MARKET' AND NOT EXISTS (SELECT 1 FROM app.deliveries prev WHERE prev.delivery_id=d.previous_delivery_id
          AND prev.created_at>=to_timestamp($1::bigint/1000.0) AND prev.created_at<to_timestamp($2::bigint/1000.0))))
        AND d.created_at>=to_timestamp($1::bigint/1000.0) AND d.created_at<to_timestamp($2::bigint/1000.0))
      SELECT count(*)::text AS transactions,COALESCE(sum(goods),0)::text AS goods_vnd FROM trades`,[p.fromMs,p.toMs])).rows[0]!;
    const ranking=(await c.query<{shop_id:string;orders:string;goods:string}>(`WITH t AS (
      SELECT shop_id,items_total_vnd AS goods FROM app.orders WHERE created_at>=to_timestamp($1::bigint/1000.0) AND created_at<to_timestamp($2::bigint/1000.0)
      UNION ALL SELECT shop_id,goods_value_vnd FROM app.deliveries WHERE source='DIRECT' AND previous_delivery_id IS NULL
        AND created_at>=to_timestamp($1::bigint/1000.0) AND created_at<to_timestamp($2::bigint/1000.0))
      SELECT shop_id,count(*)::text AS orders,sum(t.goods)::text AS goods FROM t
      GROUP BY shop_id ORDER BY count(*) DESC,shop_id LIMIT 101`,[p.fromMs,p.toMs])).rows;
    const quality=(await c.query<{reviews:string;stars:string|null;complaints:string;seconds:string|null}>(`SELECT
      (SELECT count(*) FROM app.reviews WHERE created_at>=to_timestamp($1::bigint/1000.0) AND created_at<to_timestamp($2::bigint/1000.0))::text AS reviews,
      (SELECT round(avg(stars),2) FROM app.reviews WHERE created_at>=to_timestamp($1::bigint/1000.0) AND created_at<to_timestamp($2::bigint/1000.0))::text AS stars,
      (SELECT count(*) FROM app.complaints c WHERE c.created_at>=to_timestamp($1::bigint/1000.0) AND c.created_at<to_timestamp($2::bigint/1000.0) AND ${complaintScopeSql('c',3,4)})::text AS complaints,
      (SELECT round(avg(extract(epoch FROM(c.closed_at-c.created_at)))) FROM app.complaints c WHERE c.closed_at>=to_timestamp($1::bigint/1000.0) AND c.closed_at<to_timestamp($2::bigint/1000.0) AND ${complaintScopeSql('c',3,4)})::text AS seconds`,[p.fromMs,p.toMs,complaintScope.shop,complaintScope.driver])).rows[0]!;
    let shopPayments:JsonObject={status:'FORBIDDEN'};
    if(money){
      const r=(await c.query<{total:string;count:string}>(`SELECT COALESCE(sum(actual_amount_vnd),0)::text AS total,count(*)::text AS count FROM app.business_finance_requests
        WHERE kind='SHOP_PAYMENT' AND state='CONFIRMED' AND resolved_at>=to_timestamp($1::bigint/1000.0) AND resolved_at<to_timestamp($2::bigint/1000.0)`,[p.fromMs,p.toMs])).rows[0]!;
      shopPayments={status:'OK',confirmed_vnd:safe(r.total),confirmed_count:safe(r.count)};
    }
    return {transactions:safe(rows.transactions!),goods_vnd:safe(rows.goods_vnd!),goods_note:'Giá trị đơn tạo trong kỳ, gồm cả đơn hủy; mỗi đơn chỉ tính một lần. Không phải doanh thu nền tảng.',ranking_truncated:ranking.length>100,ranking:ranking.slice(0,100).map(r=>({shop_id:r.shop_id,orders:safe(r.orders),goods_vnd:safe(r.goods)})),quality:{reviews:safe(quality.reviews),average_stars:quality.stars===null?null:Number(quality.stars),complaints:safe(quality.complaints),average_resolution_seconds:quality.seconds===null?null:safe(quality.seconds)},shop_payments:shopPayments};
  }
}
