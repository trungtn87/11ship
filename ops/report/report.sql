
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

WITH params AS (
  SELECT
    (:'report_day')::date                                                       AS today,
    ((:'report_day')::date - 7)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'      AS lo,
    ((:'report_day')::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'      AS hi,
    (:'report_day')::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'            AS t_lo,
    ((:'report_day')::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'      AS t_hi
),
days AS (
  SELECT gs::date AS d
    FROM params p, generate_series(p.today - 7, p.today, interval '1 day') AS gs
),

order_day AS (
  SELECT (o.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         count(*)                                                                         AS orders,
         count(*) FILTER (WHERE o.status = 'PENDING_CONFIRMATION')                        AS pending,
         count(*) FILTER (WHERE o.status = 'PREPARING')                                   AS preparing,
         count(*) FILTER (WHERE o.status = 'COMPLETED')                                   AS completed,
         count(*) FILTER (WHERE o.status IN ('CANCELLED_BY_CUSTOMER','CANCELLED_BY_SHOP',
                                             'CANCELLED_BY_SYSTEM','REJECTED_BY_SHOP'))   AS cancelled,
         count(*) FILTER (WHERE o.status = 'NOT_COMPLETED')                               AS not_completed,
         COALESCE(sum(o.items_total_vnd) FILTER (WHERE o.status = 'COMPLETED'), 0)        AS revenue_vnd
    FROM app.orders o
    CROSS JOIN params p
   WHERE o.created_at >= p.lo AND o.created_at < p.hi
   GROUP BY 1
),

commission_day AS (
  SELECT (e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         COALESCE(sum(-e.delta_vnd), 0)                        AS commission_vnd
    FROM app.wallet_ledger_entries e
    CROSS JOIN params p
   WHERE e.entry_kind = 'COMMISSION_DEBIT'
     AND e.created_at >= p.lo AND e.created_at < p.hi
   GROUP BY 1
),

topup_day AS (
  SELECT (t.received_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         count(*)                                              AS topup_count,
         COALESCE(sum(t.actual_amount_vnd), 0)                 AS topup_vnd
    FROM app.wallet_topups t
    CROSS JOIN params p
   WHERE t.received_at >= p.lo AND t.received_at < p.hi
   GROUP BY 1
),

topup_error_day AS (
  SELECT (s.received_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         count(*)                                              AS topup_error
    FROM app.sepay_transfer_inbox s
    CROSS JOIN params p
   WHERE s.state = 'NEEDS_ADMIN'
     AND s.received_at >= p.lo AND s.received_at < p.hi
   GROUP BY 1
),

otp_day AS (
  SELECT (j.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         count(*)                                              AS otp_total,
         count(*) FILTER (WHERE j.status IN ('FAILED','UNKNOWN','EXPIRED')) AS otp_failed
    FROM app.sms_jobs j
    CROSS JOIN params p
   WHERE j.created_at >= p.lo AND j.created_at < p.hi
   GROUP BY 1
),

user_day AS (
  SELECT (u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d,
         count(*)                                              AS new_users
    FROM app.users u
    CROSS JOIN params p
   WHERE u.created_at >= p.lo AND u.created_at < p.hi
   GROUP BY 1
),

daily AS (
  SELECT ds.d                                  AS day,
         COALESCE(od.orders, 0)                AS orders,
         COALESCE(od.pending, 0)               AS pending,
         COALESCE(od.preparing, 0)             AS preparing,
         COALESCE(od.completed, 0)             AS completed,
         COALESCE(od.cancelled, 0)             AS cancelled,
         COALESCE(od.not_completed, 0)         AS not_completed,
         COALESCE(od.revenue_vnd, 0)           AS revenue_vnd,
         COALESCE(cd.commission_vnd, 0)        AS commission_vnd,
         COALESCE(td.topup_count, 0)           AS topup_count,
         COALESCE(td.topup_vnd, 0)             AS topup_vnd,
         COALESCE(ted.topup_error, 0)          AS topup_error,
         COALESCE(ot.otp_total, 0)             AS otp_total,
         COALESCE(ot.otp_failed, 0)            AS otp_failed,
         COALESCE(ud.new_users, 0)             AS new_users
    FROM days ds
    LEFT JOIN order_day od         ON od.d  = ds.d
    LEFT JOIN commission_day cd    ON cd.d  = ds.d
    LEFT JOIN topup_day td         ON td.d  = ds.d
    LEFT JOIN topup_error_day ted  ON ted.d = ds.d
    LEFT JOIN otp_day ot           ON ot.d  = ds.d
    LEFT JOIN user_day ud          ON ud.d  = ds.d
)
SELECT json_build_object(
  'today',  (SELECT today FROM params),
  'daily',  (SELECT json_agg(json_build_object(
              'day', dl.day,
              'orders', dl.orders, 'pending', dl.pending, 'preparing', dl.preparing,
              'completed', dl.completed, 'cancelled', dl.cancelled, 'not_completed', dl.not_completed,
              'revenue_vnd', dl.revenue_vnd, 'commission_vnd', dl.commission_vnd,
              'topup_count', dl.topup_count, 'topup_vnd', dl.topup_vnd, 'topup_error', dl.topup_error,
              'otp_total', dl.otp_total, 'otp_failed', dl.otp_failed,
              'new_users', dl.new_users) ORDER BY dl.day)
             FROM daily dl),
  'active_shops', (SELECT count(DISTINCT o.shop_id) FROM app.orders o CROSS JOIN params p
                    WHERE o.created_at >= p.t_lo AND o.created_at < p.t_hi),
  'active_shippers', (SELECT count(DISTINCT a.driver_id) FROM app.delivery_assignments a CROSS JOIN params p
                       WHERE a.accepted_at >= p.t_lo AND a.accepted_at < p.t_hi),
  'open_incidents', (SELECT json_build_object(
                       'total',    count(*) FILTER (WHERE i.status <> 'CLOSED'),
                       'critical', count(*) FILTER (WHERE i.status <> 'CLOSED' AND i.severity = 'CRITICAL'))
                       FROM app.ops_incidents i),
  'gateway_ready', (SELECT count(*) FROM app.sms_gateway_devices g
                     WHERE g.status = 'ACTIVE'
                       AND g.revoked_at IS NULL
                       AND g.last_seen_at > now() - (:'gateway_window_s' || ' seconds')::interval
                       AND g.sms_permission IS TRUE
                       AND g.paused IS NOT TRUE),
  'backup', (SELECT json_build_object('ok', b.ok, 'finished_at', b.finished_at, 'detail_code', b.detail_code)
               FROM app.ops_backup_reports b
              WHERE b.kind = 'BACKUP'
              ORDER BY b.finished_at DESC
              LIMIT 1),
  'deploy', (SELECT json_build_object('component', d.component, 'to_version', d.to_version,
                                      'status', d.status, 'started_at', d.started_at,
                                      'health_result', d.health_result)
               FROM app.ops_deploys d
              ORDER BY d.started_at DESC
              LIMIT 1),
  'banned_terms', (SELECT COALESCE(json_agg(t.folded_term ORDER BY t.folded_term), '[]'::json)
                     FROM app.menu_moderation_terms t WHERE t.kind = 'BANNED'),
  'menu_items', (SELECT CASE WHEN EXISTS (SELECT 1 FROM app.menu_moderation_terms WHERE kind = 'BANNED')
                             THEN COALESCE((SELECT json_agg(json_build_object('name', m.name, 'description', m.description))
                                              FROM (SELECT i.name, i.description FROM app.menu_items i
                                                     WHERE i.status = 'VISIBLE' ORDER BY i.item_id LIMIT 20000) m), '[]'::json)
                             ELSE '[]'::json END),
  'withdrawals_pending', (SELECT json_build_object('count', count(*),
                                                 'amount_vnd', COALESCE(sum(w.amount_vnd), 0))
                            FROM app.wallet_withdrawals w
                           WHERE w.state IN ('PENDING','PROCESSING','RECONCILIATION'))
) AS report;

COMMIT;
