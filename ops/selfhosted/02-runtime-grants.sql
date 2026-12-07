-- 02-runtime-grants.sql — explicit per-table privileges of the runtime role ship11_app on the self-hosted staging
-- PostgreSQL (M00-VPS-01). Run AFTER `npm run db:migrate:remote -- --apply` created the tables, as the migration role
-- (it owns schema app and every table), connected to database ship11_staging over verified TLS:
--
--   psql "host=localhost port=5432 dbname=ship11_staging user=ship11_migrator sslmode=verify-full sslrootcert=<ca.crt>" \
--        -v ON_ERROR_STOP=1 -f 02-runtime-grants.sql
--
-- Idempotent: GRANT of a privilege that is already held changes nothing. There is no ALTER DEFAULT PRIVILEGES, no
-- sequence grant (no sequences are used), no GRANT ALL, no TRUNCATE/REFERENCES/TRIGGER, and no access to
-- app.pgmigrations. audit_logs is SELECT + INSERT only (never updated or deleted). This file is the same matrix as the table in
-- ops/runbooks/render-supabase-staging.md section 3 (derived from reading the source); tests/selfhosted checks that the
-- two stay equal and that they cover exactly the tables the migrations create. A new migration that adds a table must
-- add its row to BOTH places in the same change.
--
-- Contains no secret.

GRANT SELECT, INSERT, UPDATE ON app.users TO ship11_app;
GRANT SELECT, INSERT ON app.user_roles TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.phone_verifications TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.verification_proofs TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.sessions TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_login_limits TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.account_delete_limits TO ship11_app;
GRANT SELECT, UPDATE ON app.service_areas TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shops TO ship11_app;
-- UPDATE is required by ShopRepository.lockOwnedShop SELECT ... FOR UPDATE, even with no matching row.
GRANT SELECT, INSERT, UPDATE ON app.shop_members TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.drivers TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.shop_business_hours TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.idempotency_records TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.outbox_events TO ship11_app;
-- M12: the administration reads the audit log (Nhật ký, the configuration history). It is still never updated or deleted: SELECT and INSERT only.
GRANT SELECT, INSERT ON app.audit_logs TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_memberships TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_auth_challenges TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.admin_totp_factors TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_sessions TO ship11_app;
GRANT SELECT ON app.admin_auth_limit_config TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_auth_limits TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_invitations TO ship11_app;
GRANT SELECT, INSERT ON app.admin_invitation_permissions TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_sensitive_operations TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_activation_attempts TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.admin_activation_otp_challenges TO ship11_app;
GRANT SELECT, INSERT ON app.admin_profiles TO ship11_app;
GRANT SELECT, INSERT ON app.admin_app_permissions TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.customer_profiles TO ship11_app;
GRANT SELECT, INSERT ON app.user_consents TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_device_keys TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_device_challenges TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_device_registration_grants TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_device_bindings TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_device_key_links TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.client_session_bindings TO ship11_app;
GRANT SELECT, INSERT ON app.client_device_request_nonces TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.sms_gateway_devices TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.sms_gateway_control TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.sms_jobs TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.menu_categories TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.menu_images TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.menu_items TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.system_settings TO ship11_app;
GRANT SELECT, INSERT ON app.system_setting_changes TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.driver_bank_accounts TO ship11_app;
GRANT SELECT, INSERT ON app.driver_events TO ship11_app;
GRANT SELECT, UPDATE ON app.shipper_wallet_parameters TO ship11_app;
GRANT SELECT, INSERT ON app.shipper_wallet_parameter_changes TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.customers TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.customer_addresses TO ship11_app;
-- M04-A1/B2.2b: the Shipper wallet core. The runtime role creates a zero wallet and (B2.2b, one TOPUP posting in the Admin confirmation transaction) updates its
-- balance and appends a TOPUP ledger row; the ledger gate refuses every other kind and the ledger is append-only (no UPDATE, no DELETE).
GRANT SELECT, INSERT, UPDATE ON app.driver_wallets TO ship11_app;
GRANT SELECT, INSERT ON app.wallet_ledger_entries TO ship11_app;
-- M04-A2 / M07: the hold table. The runtime role reserves a COMMISSION hold for an ACTIVE assignment and resolves it once (CAPTURED or RELEASED); the hold gate refuses
-- every hold without a valid delivery assignment (a WITHDRAWAL hold stays refused until M04-C) and nothing is ever deleted.
GRANT SELECT, INSERT, UPDATE ON app.wallet_holds TO ship11_app;
-- M04-B1: topup sources. READ ONLY for the runtime role: no INSERT, UPDATE or DELETE on any of them, no UPDATE of the wallet and no INSERT into the ledger
-- (money cannot be posted in B1). The matrix must list every table, hence a SELECT row for each; B2/B3 narrow or extend it in the migration that opens a writer.
-- M04-B2.2a/b: SYSTEM adds a receiving account (INSERT, always can_receive = false) and switches receiving on or off (UPDATE of the flag; never DELETE).
GRANT SELECT, INSERT, UPDATE ON app.system_owned_bank_accounts TO ship11_app;
-- M04-B2.1: the Shipper creates a PENDING request and cancels it (INSERT, UPDATE). Nothing else of money is writable: topups, bank records, system accounts, ledger and wallet stay as above.
GRANT SELECT, INSERT, UPDATE ON app.wallet_topup_requests TO ship11_app;
-- M04-B2.2b: the Admin confirmation records the bank transaction once and the confirmed topup (INSERT only; both append-only).
GRANT SELECT, INSERT ON app.wallet_bank_transactions TO ship11_app;
GRANT SELECT, INSERT ON app.wallet_topups TO ship11_app;
-- M04 SePay automatic top-up (step 1): the verified webhook inbox. The runtime role records each event (INSERT) and sets its outcome (UPDATE, a trigger
-- refuses any change of identity and any move off CREDITED or IGNORED). Never DELETE: a trigger refuses it for every role.
GRANT SELECT, INSERT, UPDATE ON app.sepay_transfer_inbox TO ship11_app;
-- M04 SePay reconciliation (step 2): the runtime reads and advances the one cursor row (the migration seeds it; no INSERT, no DELETE).
GRANT SELECT, UPDATE ON app.sepay_reconciliation_cursor TO ship11_app;
-- M04-B2.2a: finance rights of the administration. SYSTEM gives (INSERT) and takes back (UPDATE) each right; never DELETE. Default deny: no row = no right.
GRANT SELECT, INSERT, UPDATE ON app.admin_finance_grants TO ship11_app;
-- M04-C: the withdrawal. The Shipper creates a request (INSERT) and the Admin / the Shipper move it along the state machine (UPDATE, guarded by a trigger; never DELETE). The
-- event trail and the commission policy versions are append-only (INSERT, never UPDATE or DELETE: triggers refuse them for every role).
GRANT SELECT, INSERT, UPDATE ON app.wallet_withdrawals TO ship11_app;
GRANT SELECT, INSERT ON app.wallet_withdrawal_events TO ship11_app;
GRANT SELECT, INSERT ON app.wallet_commission_policies TO ship11_app;
-- Shop wallet with a monthly fee and the monthly promotion (Owner 2026-12-06). The shop wallet is created at zero and moved by the settlement and the top-up (INSERT, UPDATE); its
-- ledger, topups, fee accruals and settlements are append-only (INSERT only: triggers refuse UPDATE and DELETE for every role). Promotion buckets are created lazily and only
-- ever raised by use (INSERT, UPDATE); the Shipper promotion usage is append-only. The fee parameters are seeded by the migration; SYSTEM updates them and the change log is append-only.
GRANT SELECT, INSERT, UPDATE ON app.shop_wallets TO ship11_app;
GRANT SELECT, INSERT ON app.shop_wallet_ledger_entries TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shop_wallet_topup_requests TO ship11_app;
GRANT SELECT, INSERT ON app.shop_wallet_topups TO ship11_app;
GRANT SELECT, INSERT ON app.shop_fee_accruals TO ship11_app;
GRANT SELECT, INSERT ON app.shop_wallet_settlements TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shop_promo_buckets TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shop_bank_accounts TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shop_wallet_withdrawals TO ship11_app;
GRANT SELECT, INSERT ON app.shop_wallet_withdrawal_events TO ship11_app;
GRANT SELECT, INSERT ON app.shop_wallet_withdrawal_payouts TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shipper_promo_buckets TO ship11_app;
GRANT SELECT, INSERT ON app.driver_promo_usages TO ship11_app;
GRANT SELECT, INSERT ON app.shipper_promo_refunds TO ship11_app;
GRANT SELECT, INSERT ON app.wallet_bank_transaction_claims TO ship11_app;
GRANT SELECT, UPDATE ON app.wallet_fee_parameters TO ship11_app;
GRANT SELECT, INSERT ON app.wallet_fee_parameter_changes TO ship11_app;
-- M06-A: the shipping-fee table. Versions are immutable (a trigger refuses UPDATE/DELETE/TRUNCATE for every role): the runtime only appends and reads. The draft is
-- the one seeded row; the runtime reads it and updates it (never deletes: a trigger refuses).
GRANT SELECT, INSERT ON app.shipping_fee_policy_versions TO ship11_app;
GRANT SELECT, UPDATE ON app.shipping_fee_policy_drafts TO ship11_app;
-- M06-B/C: the eligibility parameters (one seeded row: read and version-checked update, never deleted) and their append-only change log.
GRANT SELECT, UPDATE ON app.shipping_eligibility_parameters TO ship11_app;
GRANT SELECT, INSERT ON app.shipping_eligibility_parameter_changes TO ship11_app;
-- M06 v1.1: the shipping-fee agreement. The agreement row is read, inserted once per delivery and updated by the M06 service under FOR UPDATE (a trigger refuses DELETE,
-- TRUNCATE, identity changes, a shorter deadline and any status move off the graph); its event log is append-only (a trigger refuses UPDATE, DELETE and TRUNCATE).
GRANT SELECT, INSERT, UPDATE ON app.shipping_fee_agreements TO ship11_app;
GRANT SELECT, INSERT ON app.shipping_fee_agreement_events TO ship11_app;
-- M07: the delivery flow. The services write these under the lock order (Shipper, delivery, assignment, wallet); triggers refuse DELETE and any move off the state graph.
-- The commission (M04-A2.2 inside the M07 migration) reserves a hold, captures it into the ledger once, or releases it: hence UPDATE of the wallet and INSERT of the
-- ledger and the hold above, each guarded by the source-gate triggers (an INSERT needs an assignment) and the deferred invariants. Events and incidents never
-- change history: events are INSERT only. The latest Shipper position is one row per Shipper (upsert), never a trail.
GRANT SELECT, INSERT, UPDATE ON app.deliveries TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.delivery_assignments TO ship11_app;
GRANT SELECT, INSERT ON app.delivery_events TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.delivery_incidents TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.shipper_latest_locations TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.delivery_tracking_links TO ship11_app;

-- M10: food orders. The cart is a working copy (replaced or cleared: hence DELETE of it only); an Order is created and moved along its status graph, its lines are
-- written once and only the shop's edit columns change; nothing of an Order is ever deleted (triggers refuse it) and its event log is append-only.
GRANT SELECT, INSERT, UPDATE, DELETE ON app.customer_carts TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.orders TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.order_items TO ship11_app;
GRANT SELECT, INSERT ON app.order_events TO ship11_app;
-- #191: the order chat. A message is only inserted and read (a trigger refuses any update); DELETE is for the retention job (chat.retention_days after the file closes).
GRANT SELECT, INSERT, DELETE ON app.order_chat_messages TO ship11_app;
-- #191: evidence holds on a chat (placed, then released once: INSERT and UPDATE; never deleted).
GRANT SELECT, INSERT, UPDATE ON app.order_chat_holds TO ship11_app;
-- #218: address change requests for confirmed orders and direct deliveries; never deleted.
GRANT SELECT, INSERT, UPDATE ON app.address_change_requests TO ship11_app;
-- P6-2 (#294): the immutable route snapshot of a checkout quote. Written once (INSERT) and read; a trigger refuses UPDATE, DELETE and TRUNCATE.
GRANT SELECT, INSERT ON app.route_snapshots TO ship11_app;

-- PR #165: the public IDs/counters are allocated and mutated by SECURITY DEFINER
-- triggers only; the runtime role may read them but must not update the counters.
GRANT SELECT ON app.shop_public_ids TO ship11_app;
GRANT SELECT ON app.shop_display_counters TO ship11_app;
GRANT SELECT ON app.shop_display_numbers TO ship11_app;

-- M08: notifications. The inbox, the push attempts and their bookkeeping. DELETE exists only where the retention pass removes rows after the total window
-- (Order, Delivery, ledger and audit rows are never touched); a push token is ended, never deleted.
GRANT SELECT, INSERT, UPDATE ON app.notification_push_tokens TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.notification_config TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.notification_broadcasts TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.notifications TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.notification_pushes TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.notification_consumed_events TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.notification_reminders TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.notification_offer_rounds TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.notification_settings TO ship11_app;

-- M13: operations, alerts and updates. The log and the metrics are append-only (a trigger refuses UPDATE of the log); DELETE exists only where the retention pass
-- removes expired operational rows. No business table is granted here; nothing in M13 deletes an order, wallet, fee or account row.
GRANT SELECT, INSERT, UPDATE ON app.ops_config TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_admin_scopes TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.ops_incidents TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.ops_events TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_checks TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.ops_metrics TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.ops_metrics_hourly TO ship11_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.ops_notifications TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_maintenance TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_gateway_telemetry TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_ingest_keys TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_releases TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_version_reports TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_deploys TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.ops_backup_reports TO ship11_app;
-- M11: ratings and complaints. Nothing is ever deleted (guard triggers); messages, moderations and reply history are append-only. The complaint code comes from
-- app.next_complaint_code() (03-runtime-function-grants.sql), not from a sequence privilege.
GRANT SELECT, INSERT, UPDATE ON app.reviews TO ship11_app;
GRANT SELECT, INSERT ON app.review_moderations TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.review_replies TO ship11_app;
GRANT SELECT, INSERT ON app.review_reply_history TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.complaints TO ship11_app;
GRANT SELECT, INSERT ON app.complaint_messages TO ship11_app;
-- #261: the orphan-picture janitor (AttachmentJanitor) deletes a picture that was never attached and is older than 24 hours. The row guard
-- (migration 1797379200000) refuses every other delete, linked evidence included, and TRUNCATE stays refused. No other privilege is added.
-- Rollback of this DELETE: ops/selfhosted/05-rollback-complaint-attachment-delete.sql. Re-running this file on a rolled-back release grants it again.
GRANT SELECT, INSERT, UPDATE, DELETE ON app.complaint_attachments TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.complaint_reconsiderations TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.complaint_adjustments TO ship11_app;

-- M04 adjustments (posted by the wallet package for a decision of M11): the record is append-only. The ledger row it comes with is covered by the ledger grant above.
GRANT SELECT, INSERT ON app.wallet_adjustments TO ship11_app;

-- Owner order 2026-11-23: the erasure request (one-time, OTP-confirmed) is written by the app; anonymize_app_user uses it up in its own transaction.
GRANT SELECT, INSERT ON app.account_deletion_requests TO ship11_app;

-- #153: stage policy and append-only cancellation facts.
GRANT SELECT, UPDATE ON app.order_timeout_policy TO ship11_app;
GRANT SELECT, INSERT ON app.order_timeout_policy_changes TO ship11_app;
-- M07: SYSTEM-configured fee-answer time and its append-only change history.
GRANT SELECT, UPDATE ON app.order_parameters TO ship11_app;
GRANT SELECT, INSERT ON app.order_parameter_changes TO ship11_app;
-- #117: SYSTEM-configured SMS OTP limits (one row), their append-only history and the durable per-IP request counter (old rows are deleted by the requests).
GRANT SELECT, UPDATE ON app.otp_policy TO ship11_app;
GRANT SELECT, INSERT ON app.otp_policy_changes TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.otp_ip_requests TO ship11_app;
GRANT SELECT, INSERT ON app.cancellation_transitions TO ship11_app;

-- M12-E: report export jobs. A job row is updated by the runner (QUEUED -> RUNNING -> DONE/FAILED/EXPIRED) and never deleted (trigger); the file bytes live in their own table
-- and are removed when the file expires.
GRANT SELECT, INSERT, UPDATE ON app.report_export_jobs TO ship11_app;
GRANT SELECT, INSERT, DELETE ON app.report_export_files TO ship11_app;

-- M12-F: backup records are written by the operating team's backup job (database owner role), the application only READS them. Restore requests are inserted and cancelled
-- by SYSTEM through the Web Admin; an operator moves them on with the owner role. Neither table is ever deleted (trigger).
GRANT SELECT ON app.backup_records TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.restore_requests TO ship11_app;
-- "Sao lưu ngay": the application only queues a job (INSERT) and reads it; the backup job moves it on with the owner role. Never deleted (trigger).
GRANT SELECT, INSERT ON app.backup_jobs TO ship11_app;

-- Operations analytics and flag-only anomaly cases (#241/#242): the 15-minute Online snapshots are inserted and pruned by the retention step; the cases are created and moved
-- along review states; the case trail is append-only; the settings are one seeded row that SYSTEM updates (never inserted or deleted by the application).
GRANT SELECT, INSERT, DELETE ON app.ops_online_snapshots TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.ops_anomaly_cases TO ship11_app;
GRANT SELECT, INSERT ON app.ops_anomaly_case_events TO ship11_app;
GRANT SELECT, UPDATE ON app.ops_anomaly_settings TO ship11_app;

-- Business Dashboard: scoped operational rows and append-only financial evidence.
GRANT SELECT, INSERT, UPDATE ON app.business_finance_requests TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.business_finance_reads TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.business_push_subscriptions TO ship11_app;
GRANT SELECT, INSERT, UPDATE ON app.business_push_jobs TO ship11_app;
GRANT SELECT, UPDATE ON app.business_discord_jobs TO ship11_app;
GRANT SELECT, INSERT ON app.business_finance_messages TO ship11_app;
GRANT SELECT, INSERT ON app.business_bank_receipts TO ship11_app;
GRANT SELECT, UPDATE ON app.shop_finance_policy TO ship11_app;
GRANT SELECT, INSERT ON app.shop_entitlement_grants TO ship11_app;
