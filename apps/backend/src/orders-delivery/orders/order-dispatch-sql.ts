import { SCHEDULE_REMINDER_LEAD_MS } from './order-constants';

export const DISPATCH_SINCE_SQL = `GREATEST(o.confirmed_at, o.scheduled_for - (${SCHEDULE_REMINDER_LEAD_MS} * interval '1 millisecond'))`;

export const awaitingDispatchSql = (waitedMsParam: string): string =>
  `o.status = 'PREPARING' AND NOT EXISTS (SELECT 1 FROM app.deliveries d WHERE d.order_id = o.order_id)
   AND ${DISPATCH_SINCE_SQL} <= clock_timestamp() - (${waitedMsParam}::bigint * interval '1 millisecond')`;
