\set ON_ERROR_STOP on
BEGIN READ ONLY;
WITH expected(table_name, privileges) AS (
  VALUES
    ('users', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('user_roles', ARRAY['SELECT', 'INSERT']::text[]),
    ('phone_verifications', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('verification_proofs', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('sessions', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_login_limits', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_login_failures', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('account_delete_limits', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('service_areas', ARRAY['SELECT', 'UPDATE']::text[]),
    ('shops', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_members', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('drivers', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_business_hours', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('idempotency_records', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('outbox_events', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('audit_logs', ARRAY['SELECT', 'INSERT']::text[]),
    ('admin_memberships', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_auth_challenges', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_totp_factors', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('admin_sessions', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_auth_limit_config', ARRAY['SELECT']::text[]),
    ('admin_auth_limits', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_invitations', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_invitation_permissions', ARRAY['SELECT', 'INSERT']::text[]),
    ('admin_sensitive_operations', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_activation_attempts', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_activation_otp_challenges', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('admin_profiles', ARRAY['SELECT', 'INSERT']::text[]),
    ('admin_app_permissions', ARRAY['SELECT', 'INSERT']::text[]),
    ('customer_profiles', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('user_consents', ARRAY['SELECT', 'INSERT']::text[]),
    ('zalo_identities', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('shop_short_links', ARRAY['SELECT', 'INSERT']::text[]),
    ('client_device_keys', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_device_challenges', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_device_registration_grants', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_device_bindings', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_device_key_links', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_session_bindings', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('client_device_request_nonces', ARRAY['SELECT', 'INSERT']::text[]),
    ('sms_gateway_devices', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('sms_gateway_control', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('sms_jobs', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('menu_categories', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('menu_images', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('menu_items', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('menu_item_revisions', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('menu_moderation_terms', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('system_settings', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('system_setting_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('driver_bank_accounts', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('driver_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('shipper_wallet_parameters', ARRAY['SELECT', 'UPDATE']::text[]),
    ('shipper_wallet_parameter_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('customers', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('customer_addresses', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('driver_wallets', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('wallet_ledger_entries', ARRAY['SELECT', 'INSERT']::text[]),
    ('wallet_holds', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('system_owned_bank_accounts', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('wallet_topup_requests', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('wallet_bank_transactions', ARRAY['SELECT', 'INSERT']::text[]),
    ('wallet_topups', ARRAY['SELECT', 'INSERT']::text[]),
    ('wallet_withdrawals', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('wallet_withdrawal_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('wallet_withdrawal_evidence_voids', ARRAY['SELECT', 'INSERT']::text[]),
    ('sepay_transfer_inbox', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('sepay_reconciliation_cursor', ARRAY['SELECT', 'UPDATE']::text[]),
    ('wallet_commission_policies', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallets', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_wallet_ledger_entries', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallet_topup_requests', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_wallet_topups', ARRAY['SELECT', 'INSERT']::text[]),
    ('einvoice_jobs', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('topup_invoice_buyers', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('shop_fee_accruals', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallet_settlements', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallet_arrears_payments', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_promo_buckets', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_debt_reminder_state', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_bank_accounts', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_bank_rejections', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallet_withdrawals', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_wallet_withdrawal_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallet_withdrawal_payouts', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_wallet_withdrawal_payout_voids', ARRAY['SELECT', 'INSERT']::text[]),
    ('shipper_promo_buckets', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('driver_promo_usages', ARRAY['SELECT', 'INSERT']::text[]),
    ('shipper_promo_refunds', ARRAY['SELECT', 'INSERT']::text[]),
    ('wallet_bank_transaction_claims', ARRAY['SELECT', 'INSERT']::text[]),
    ('wallet_fee_parameters', ARRAY['SELECT', 'UPDATE']::text[]),
    ('wallet_fee_parameter_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('company_profile_history', ARRAY['SELECT', 'INSERT']::text[]),
    ('compliance_rules', ARRAY['SELECT', 'INSERT']::text[]),
    ('compliance_tasks', ARRAY['SELECT', 'INSERT']::text[]),
    ('compliance_reminders', ARRAY['SELECT', 'INSERT']::text[]),
    ('compliance_receipts', ARRAY['SELECT', 'INSERT']::text[]),
    ('company_documents', ARRAY['SELECT', 'INSERT']::text[]),
    ('company_document_decisions', ARRAY['SELECT', 'INSERT']::text[]),
    ('admin_finance_grants', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shipping_fee_policy_versions', ARRAY['SELECT', 'INSERT']::text[]),
    ('shipping_fee_policy_drafts', ARRAY['SELECT', 'UPDATE']::text[]),
    ('shipping_eligibility_parameters', ARRAY['SELECT', 'UPDATE']::text[]),
    ('shipping_eligibility_parameter_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('shipping_fee_agreements', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shipping_fee_agreement_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('deliveries', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('delivery_assignments', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('delivery_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('delivery_incidents', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shipper_latest_locations', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('delivery_tracking_links', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('shop_public_ids', ARRAY['SELECT']::text[]),
    ('shop_display_counters', ARRAY['SELECT']::text[]),
    ('shop_display_numbers', ARRAY['SELECT']::text[]),
    ('customer_carts', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('orders', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('order_items', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('order_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('order_chat_messages', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('order_chat_holds', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('address_change_requests', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('route_snapshots', ARRAY['SELECT', 'INSERT']::text[]),
    ('order_timeout_policy', ARRAY['SELECT', 'UPDATE']::text[]),
    ('order_timeout_policy_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('order_parameters', ARRAY['SELECT', 'UPDATE']::text[]),
    ('order_parameter_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('otp_policy', ARRAY['SELECT', 'UPDATE']::text[]),
    ('otp_policy_changes', ARRAY['SELECT', 'INSERT']::text[]),
    ('otp_ip_requests', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('cancellation_transitions', ARRAY['SELECT', 'INSERT']::text[]),
    ('report_export_jobs', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('report_export_files', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('backup_records', ARRAY['SELECT']::text[]),
    ('restore_requests', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('backup_jobs', ARRAY['SELECT', 'INSERT']::text[]),
    ('ops_online_snapshots', ARRAY['DELETE', 'INSERT', 'SELECT']::text[]),
    ('ops_anomaly_cases', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_anomaly_case_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('ops_anomaly_settings', ARRAY['SELECT', 'UPDATE']::text[]),
    ('business_finance_requests', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('business_finance_reads', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('business_push_subscriptions', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('business_push_jobs', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('business_discord_jobs', ARRAY['SELECT', 'UPDATE']::text[]),
    ('business_finance_messages', ARRAY['SELECT', 'INSERT']::text[]),
    ('business_bank_receipts', ARRAY['SELECT', 'INSERT']::text[]),
    ('shop_finance_policy', ARRAY['SELECT', 'UPDATE']::text[]),
    ('shop_entitlement_grants', ARRAY['SELECT', 'INSERT']::text[]),
    ('market_listings', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('market_orders', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('market_marks', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('market_delivery_links', ARRAY['SELECT', 'INSERT']::text[]),
    ('market_catalog', ARRAY['SELECT']::text[]),
    ('market_order_state', ARRAY['SELECT']::text[]),
    ('market_events', ARRAY['SELECT', 'INSERT']::text[]),
    ('daily_active_users', ARRAY['SELECT', 'INSERT']::text[]),
    ('notification_push_tokens', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('notification_config', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('notification_broadcasts', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('notifications', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('notification_pushes', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('notification_consumed_events', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('notification_reminders', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('notification_offer_rounds', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('notification_settings', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('reviews', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('review_moderations', ARRAY['SELECT', 'INSERT']::text[]),
    ('review_replies', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('review_reply_history', ARRAY['SELECT', 'INSERT']::text[]),
    ('complaints', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('complaint_messages', ARRAY['SELECT', 'INSERT']::text[]),
    ('complaint_attachments', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('complaint_reconsiderations', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('complaint_adjustments', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('wallet_adjustments', ARRAY['SELECT', 'INSERT']::text[]),
    ('account_deletion_requests', ARRAY['SELECT', 'INSERT']::text[]),
    ('ops_config', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_admin_scopes', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_incidents', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('ops_events', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('ops_checks', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_metrics', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('ops_metrics_hourly', ARRAY['SELECT', 'INSERT', 'DELETE']::text[]),
    ('ops_notifications', ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']::text[]),
    ('ops_maintenance', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_gateway_telemetry', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_ingest_keys', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_releases', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_version_reports', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_deploys', ARRAY['SELECT', 'INSERT', 'UPDATE']::text[]),
    ('ops_backup_reports', ARRAY['SELECT', 'INSERT', 'DELETE']::text[])
), column_expected(table_name, column_name, privilege) AS (
  VALUES ('notification_consumed_events', 'outcome', 'UPDATE')
), column_checks AS (
  SELECT 'app.' || table_name || '.' || column_name || ':' || privilege AS check_name,
         CASE WHEN to_regclass('app.' || table_name) IS NULL THEN 'MISSING_TABLE'
              WHEN NOT has_column_privilege('ship11_app', to_regclass('app.' || table_name), column_name, privilege) THEN 'MISSING_PRIVILEGE'
              ELSE 'OK' END AS result
    FROM column_expected
), column_only_tables(table_name, privilege) AS (
  VALUES ('notification_consumed_events', 'UPDATE')
), column_only_checks AS (
  SELECT 'app.' || table_name || ':' || privilege || ':TABLE_WIDE' AS check_name,
         CASE WHEN to_regclass('app.' || table_name) IS NULL THEN 'MISSING_TABLE'
              WHEN has_table_privilege('ship11_app', to_regclass('app.' || table_name), privilege) THEN 'EXTRA_PRIVILEGE'
              ELSE 'OK' END AS result
    FROM column_only_tables
), cat_mode AS (
  SELECT coalesce(current_setting('ship11.complaint_attachment_delete', true), 'granted') AS mode
), table_checks AS (
  SELECT 'app.' || table_name || ':' || privilege AS check_name,
         CASE WHEN to_regclass('app.' || table_name) IS NULL THEN 'MISSING_TABLE'
              WHEN NOT has_table_privilege('ship11_app', to_regclass('app.' || table_name), privilege) THEN 'MISSING_PRIVILEGE'
              ELSE 'OK' END AS result
    FROM expected CROSS JOIN LATERAL unnest(privileges) AS p(privilege)
   CROSS JOIN cat_mode
   WHERE NOT (table_name = 'complaint_attachments' AND privilege = 'DELETE' AND cat_mode.mode = 'revoked')
), cat_expected AS (
  SELECT p.privilege
    FROM expected CROSS JOIN LATERAL unnest(privileges) AS p(privilege) CROSS JOIN cat_mode
   WHERE table_name = 'complaint_attachments' AND (p.privilege <> 'DELETE' OR cat_mode.mode = 'granted')
), cat_kinds AS (
  SELECT k AS kind,
         k IN (SELECT privilege FROM cat_expected) AS expected_kind,
         to_regclass('app.complaint_attachments') IS NOT NULL
           AND has_table_privilege('ship11_app', to_regclass('app.complaint_attachments'), k) AS actual_kind
    FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']::text[]) AS k
), cat_check AS (
  SELECT 'app.complaint_attachments:EXACT_PRIVILEGES' AS check_name,
         CASE WHEN (SELECT mode FROM cat_mode) NOT IN ('granted', 'revoked') THEN 'INVALID_MODE'
              WHEN to_regclass('app.complaint_attachments') IS NULL THEN 'MISSING_TABLE'
              WHEN NOT EXISTS (SELECT 1 FROM cat_kinds WHERE expected_kind <> actual_kind) THEN 'OK'
              ELSE (SELECT string_agg(CASE WHEN expected_kind THEN 'MISSING:' ELSE 'EXTRA:' END || kind, ' ' ORDER BY kind)
                      FROM cat_kinds WHERE expected_kind <> actual_kind)
         END AS result
), functions(signature) AS (
  VALUES ('app.purge_app_user(uuid)'), ('app.anonymize_app_user(uuid, text)'), ('app.next_shipper_code()'), ('app.next_complaint_code()'), ('app.next_business_message_sequence()'), ('app.next_shop_entitlement_sequence()'),
         ('app.shop_display_order(uuid)'), ('app.shop_display_delivery(uuid)'),
         ('app.purge_unreferenced_route_snapshots(interval)'), ('app.purge_stale_shipper_locations()'), ('app.purge_expired_client_device_proofs(integer)')
), function_checks AS (
  SELECT signature || ':EXECUTE' AS check_name,
         CASE WHEN to_regprocedure(signature) IS NULL THEN 'MISSING_FUNCTION'
              WHEN NOT has_function_privilege('ship11_app', to_regprocedure(signature), 'EXECUTE') THEN 'MISSING_PRIVILEGE'
              ELSE 'OK' END AS result
    FROM functions
), checks AS (
  SELECT * FROM table_checks
  UNION ALL SELECT * FROM function_checks
  UNION ALL SELECT * FROM column_checks
  UNION ALL SELECT * FROM column_only_checks
  UNION ALL SELECT * FROM cat_check
  UNION ALL SELECT 'app:USAGE', CASE WHEN NOT has_schema_privilege('ship11_app', 'app', 'USAGE') THEN 'MISSING_PRIVILEGE' ELSE 'OK' END
  UNION ALL SELECT 'database', CASE WHEN current_database() = 'ship11_staging' THEN 'OK' ELSE 'WRONG_DATABASE' END
)
SELECT 'SUMMARY' AS check_name,
       format('%s/%s checks OK (%s tables)', count(*) FILTER (WHERE result = 'OK'), count(*), (SELECT count(*) FROM expected)) AS result
  FROM checks
UNION ALL
SELECT check_name, result FROM checks WHERE result <> 'OK'
ORDER BY check_name;
COMMIT;
