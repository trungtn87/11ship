import { SCHEDULE_REMINDER_LEAD_MS } from './order-constants';

export const DISPATCH_SINCE_SQL = `GREATEST(o.confirmed_at, o.scheduled_for - (${SCHEDULE_REMINDER_LEAD_MS} * interval '1 millisecond'))`;

export const awaitingDispatchSql = (waitedMsParam: string): string =>
  `o.status = 'PREPARING'
   AND NOT EXISTS (SELECT 1 FROM app.deliveries d WHERE d.order_id = o.order_id AND d.picked_up_at IS NOT NULL)
   AND NOT EXISTS (
     SELECT 1 FROM app.deliveries d WHERE d.order_id = o.order_id AND d.state <> 'cancelled_by_merchant'
       AND NOT EXISTS (SELECT 1 FROM app.deliveries n WHERE n.order_id = d.order_id AND (n.created_at, n.delivery_id) > (d.created_at, d.delivery_id))
   )
   AND GREATEST(${DISPATCH_SINCE_SQL}, COALESCE((SELECT GREATEST(d.ended_at, d.updated_at) FROM app.deliveries d WHERE d.order_id = o.order_id AND d.state = 'cancelled_by_merchant'
       AND NOT EXISTS (SELECT 1 FROM app.deliveries n WHERE n.order_id = d.order_id AND (n.created_at, n.delivery_id) > (d.created_at, d.delivery_id))), '-infinity'::timestamptz)) <= clock_timestamp() - (${waitedMsParam}::bigint * interval '1 millisecond')`;
