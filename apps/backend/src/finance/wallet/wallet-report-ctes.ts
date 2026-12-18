export const WALLET_REPORT_CTES = `
  , earnings AS (
    SELECT count(DISTINCT a.driver_id)::text AS drivers, count(*)::text AS assignments,
      coalesce(sum(d.fee_vnd),0)::text AS gross,
      coalesce(sum(-e.delta_vnd),0)::text AS debited,
      coalesce(sum(p.amount_vnd),0)::text AS promo,
      count(*) FILTER (WHERE d.fee_vnd IS NULL OR a.commission_vnd IS DISTINCT FROM
        coalesce(-e.delta_vnd,0) + coalesce(p.amount_vnd,0))::text AS commission_errors
    FROM app.delivery_assignments a JOIN app.deliveries d ON a.delivery_id = d.delivery_id
    LEFT JOIN app.wallet_ledger_entries e ON e.commission_assignment_id = a.assignment_id AND e.entry_kind = 'COMMISSION_DEBIT'
    LEFT JOIN app.driver_promo_usages p ON p.assignment_id = a.assignment_id
    WHERE a.status = 'COMPLETED' AND a.ended_at >= $1 AND a.ended_at < $2
  )
  , fees AS (
    SELECT coalesce(sum(amount_vnd),0)::text AS shop_accrued
    FROM app.shop_fee_accruals WHERE created_at >= $1 AND created_at < $2
  ), settlements AS (
    SELECT coalesce(sum(from_main_vnd),0)::text AS shop_collected, coalesce(sum(from_promo_vnd),0)::text AS shop_promo
    FROM app.shop_wallet_settlements WHERE settled_at >= $1 AND settled_at < $2
  ), entries AS (
    SELECT 'DRIVER' AS owner, entry_kind, delta_vnd FROM app.wallet_ledger_entries WHERE created_at >= $1 AND created_at < $2
    UNION ALL
    SELECT 'SHOP', entry_kind, delta_vnd FROM app.shop_wallet_ledger_entries WHERE created_at >= $1 AND created_at < $2
  ), wallets AS (
    SELECT count(*)::text AS entries,
      coalesce(sum(delta_vnd) FILTER (WHERE delta_vnd > 0),0)::text AS credits,
      coalesce(sum(-delta_vnd) FILTER (WHERE delta_vnd < 0),0)::text AS debits,
      coalesce(sum(delta_vnd) FILTER (WHERE owner = 'SHOP'),0)::text AS shop_net,
      coalesce(sum(delta_vnd) FILTER (WHERE owner = 'DRIVER'),0)::text AS driver_net,
      coalesce(sum(delta_vnd) FILTER (WHERE entry_kind = 'TOPUP'),0)::text AS topups,
      coalesce(sum(-delta_vnd) FILTER (WHERE entry_kind IN ('WITHDRAWAL_DEBIT','WITHDRAW_DEBIT')),0)::text AS withdrawals,
      coalesce(sum(delta_vnd) FILTER (WHERE entry_kind = 'WITHDRAW_REFUND'),0)::text AS withdrawal_refunds
    FROM entries
  ), inbox AS (
    SELECT topup_request_id, state, transfer_amount_vnd FROM app.sepay_transfer_inbox
    WHERE transaction_at >= $1 AND transaction_at < $2 AND transfer_type = 'in'
  ), requests AS (
    SELECT topup_request_id, min(transfer_amount_vnd) AS amount, max(transfer_amount_vnd) AS largest, count(*) AS copies
    FROM inbox WHERE state IN ('CREDITED','LINKED') GROUP BY topup_request_id
  ), pairs AS (
    SELECT r.*, coalesce(t.received_at, s.received_at) AS received_at,
      t.actual_amount_vnd AS driver_credit, s.actual_amount_vnd AS shop_credit,
      le.delta_vnd AS driver_entry, se.delta_vnd AS shop_entry
    FROM requests r LEFT JOIN app.wallet_topups t ON t.request_id = r.topup_request_id
    LEFT JOIN app.shop_wallet_topups s ON s.request_id = r.topup_request_id
    LEFT JOIN app.wallet_ledger_entries le ON le.topup_id = t.topup_id AND le.entry_kind = 'TOPUP'
    LEFT JOIN app.shop_wallet_ledger_entries se ON se.topup_id = s.topup_id AND se.entry_kind = 'TOPUP'
  ), matched AS (
    SELECT *, received_at >= $1 AND received_at < $2 AND amount = largest AND num_nonnulls(driver_credit,shop_credit) = 1
       AND coalesce(driver_credit,shop_credit) = amount
       AND coalesce(driver_entry,shop_entry) IS NOT DISTINCT FROM amount AS ok
    FROM pairs
  ), bank AS (
    SELECT (SELECT count(*) FROM inbox)::text AS incoming,
      (SELECT count(*) FROM inbox WHERE state IN ('RECEIVED','NEEDS_ADMIN'))::text AS pending,
      (SELECT count(*) FROM inbox WHERE state = 'IGNORED')::text AS ignored,
      count(*) FILTER (WHERE ok)::text AS matched,
      coalesce(sum(amount) FILTER (WHERE ok),0)::text AS matched_amount,
      count(*) FILTER (WHERE ok IS NOT TRUE)::text AS unmatched,
      coalesce(sum(copies - 1),0)::text AS repeated
    FROM matched
  ), exceptions AS (
    SELECT (SELECT count(*) FROM app.wallet_withdrawals WHERE state = 'RECONCILIATION' AND created_at >= $1 AND created_at < $2)::text AS driver_cases,
      (SELECT count(*) FROM app.shop_wallet_withdrawals WHERE state = 'RECONCILIATION' AND created_at >= $1 AND created_at < $2)::text AS shop_cases
  )`;
