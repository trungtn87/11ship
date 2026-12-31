> **KHÔNG CÒN DÙNG.** Hạ tầng vận hành là VPS VinaHost; xem [docs/current/M01-production-profile-20261014.md](../../docs/current/M01-production-profile-20261014.md) và [ops/runbooks/github-vps-deploy.md](github-vps-deploy.md). File giữ để tham khảo lịch sử và vì CI còn kiểm cấu hình Render.

# Runbook — Render (free) + Supabase staging (M00-D1)

Status: **prepared, not executed.** Nothing in this runbook has been run against the real Supabase project or Render.
No secret value belongs in this file, in a commit, in a log, in evidence, or in a PR. Every `<placeholder>` below is
entered by the operator in a shell or in the Render dashboard.

> Self-hosted alternative (PostgreSQL 17 on the staging VPS, selected with `DB_REMOTE_TARGET=SELF_HOSTED`): see
> `ops/runbooks/selfhosted-postgres-staging.md`. Not setting `DB_REMOTE_TARGET` keeps everything below exactly as it is.

Target (non-secret facts from the task spec): Supabase project ref `blavybabrrhfudxxrqlz`, PostgreSQL 17.11, region
Tokyo (ap-northeast-1). Render: one Free web service from `render.yaml` (`11ship-api-staging`).

## 0. Preconditions and blockers

| Item | State |
|---|---|
| M00-D2 (staging fixtures, OTP binding) | **Fixture mode removed (2026-11-07).** `APP_ENV=staging` now needs the SMS gateway (§8). Do not set `APP_ENV=development` on Render to get around it. |
| Admin web hosted by the service | **Implemented in code (issue #49), not deployed.** Same origin as the API (§9). |
| Frontend / app for the Owner | The Admin web only; no mobile app. |
| Remote migrations | Not applied. |
| Render deploy | Not performed. `autoDeployTrigger` is `off`. |

## 1. Database endpoint

- Use the **Supabase session pooler** (port **5432**, IPv4, supports session features and advisory locks, which the
  migration lock needs). Never the transaction pooler (port 6543) and never the direct IPv6 host.
- Use the DNS host name shown in the dashboard (Connect → Session pooler). Never an IP address: the certificate host
  name is verified against it.
- Username has the pooler form `<role>.blavybabrrhfudxxrqlz`.
- The URL must have **no query string** (no `?sslmode=...`). The application and the migration tool refuse one,
  because pg lets URL parameters override explicit TLS options.
- Percent-encode special characters in the password.

## 2. TLS CA

1. Download the CA certificate from the Supabase dashboard (Database settings → SSL configuration). Treat the file as
   untrusted input until its fingerprint is recorded.
2. Record `openssl x509 -noout -fingerprint -sha256` of each certificate in the evidence file (fingerprints are not
   secret).
3. Provide the PEM through **exactly one** of `DB_SSL_CA` (PEM text; a single line with literal `\n` is accepted) or
   `DB_SSL_CA_FILE` (path of a secret file). Setting both or neither fails startup in staging/production.
4. Behaviour: chain and host name are verified (`rejectUnauthorized: true`), there is no plaintext fallback,
   `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused. A successful start logs the fixed event `db_tls_verify_full`.
5. Rotation: replace the secret, redeploy manually. Verification failures surface as safe codes only
   (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `CERT_HAS_EXPIRED`, `ERR_TLS_CERT_ALTNAME_INVALID`, ...).

## 3. Roles and schema (templates — NOT executed)

Two roles. Run once, as the Supabase admin, in the SQL editor; replace passwords with generated values that are never
written down in the repo.

```sql
CREATE ROLE ship11_migrator LOGIN PASSWORD '<generated>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE ship11_app      LOGIN PASSWORD '<generated>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT CONNECT ON DATABASE postgres TO ship11_migrator, ship11_app;
GRANT CREATE ON DATABASE postgres TO ship11_migrator;  -- needed by migration 1 (CREATE SCHEMA IF NOT EXISTS app)
CREATE SCHEMA app AUTHORIZATION ship11_migrator;      -- the migration tool never creates this schema
GRANT USAGE ON SCHEMA app TO ship11_app;
REVOKE ALL ON SCHEMA app FROM PUBLIC, anon, authenticated, service_role;
```

`GRANT CREATE ON DATABASE` is required even though schema `app` already exists: PostgreSQL checks that privilege
before honouring `IF NOT EXISTS` in the first migration (found by the disposable-database integration test; editing the
already-merged migration is not an option). It lets the migrator create further schemas in that database; keep that
role off the runtime service.

`ship11_migrator` owns schema `app`, runs `npm run db:migrate:remote`, and keeps its history table at
`app.pgmigrations` (never in `public`, which Supabase exposes through the Data API). `ship11_app` is the only role
the Render service uses.

Runtime grants are **explicit per table**, applied after the migrations create the tables. There is no
`ALTER DEFAULT PRIVILEGES`, no sequence grant (no sequences are used), and no access to `app.pgmigrations`.

| Table | Privileges for `ship11_app` |
|---|---|
| users | SELECT, INSERT, UPDATE |
| user_roles | SELECT, INSERT |
| phone_verifications | SELECT, INSERT, UPDATE |
| verification_proofs | SELECT, INSERT, UPDATE |
| sessions | SELECT, INSERT, UPDATE |
| service_areas | SELECT, UPDATE (UPDATE only because `FOR SHARE` needs it) |
| shops | SELECT, INSERT, UPDATE |
| shop_members | SELECT, INSERT, UPDATE (UPDATE because onboarding locks the OWNER row with `FOR UPDATE`) |
| drivers | SELECT, INSERT, UPDATE |
| shop_business_hours | SELECT, INSERT, DELETE |
| idempotency_records | SELECT, INSERT, UPDATE, DELETE |
| outbox_events | SELECT, INSERT, UPDATE |
| audit_logs | SELECT, INSERT (M12: the administration reads the log; never updated or deleted) |
| admin_memberships | SELECT, INSERT, UPDATE (INSERT: the activation (M01-D-ADMIN-1C) creates ADMIN-role rows; the SYSTEM row is created by the operator command; UPDATE also because `FOR UPDATE/SHARE` needs it) |
| admin_auth_challenges | SELECT, INSERT, UPDATE |
| admin_totp_factors | SELECT, INSERT, UPDATE, DELETE |
| admin_sessions | SELECT, INSERT, UPDATE |
| admin_auth_limit_config | SELECT only (written once by the operator command) |
| admin_auth_limits | SELECT, INSERT, UPDATE |
| admin_invitations | SELECT, INSERT, UPDATE (no DELETE: a trigger refuses it; UPDATE is the seal, the terminal transition and `FOR UPDATE`) |
| admin_invitation_permissions | SELECT, INSERT (snapshot rows are immutable) |
| admin_sensitive_operations | SELECT, INSERT, UPDATE (no DELETE: a trigger refuses it; UPDATE is the replace/verify/consume/attempt transition and `FOR UPDATE`) |
| admin_activation_attempts | SELECT, INSERT, UPDATE (no DELETE: a trigger refuses it; UPDATE is the state transition, the wrong-TOTP counter and `FOR UPDATE`) |
| admin_activation_otp_challenges | SELECT, INSERT, UPDATE (no DELETE: a trigger refuses it; UPDATE is promote/verify/lock/invalidate and `FOR UPDATE`) |
| admin_profiles | SELECT, INSERT (written once at activation) |
| admin_app_permissions | SELECT, INSERT (written once at activation) |
| customer_profiles | SELECT, INSERT, UPDATE (M01.02: UPDATE is the version-checked profile edit and `FOR UPDATE`; no DELETE: a customer profile is never removed by the runtime) |
| user_consents | SELECT, INSERT (M01.02: append-only; a trigger refuses UPDATE and DELETE for every role, and the runtime has neither privilege nor TRUNCATE) |
| zalo_identities | SELECT, INSERT, DELETE (Zalo Mini App: one row per Zalo account, keyed by an HMAC digest of the Zalo id; DELETE is for account deletion; no UPDATE) |
| shop_short_links | SELECT, INSERT (Zalo Mini App: stable short link slug per shop; no UPDATE or DELETE) |
| client_login_limits | SELECT, INSERT, UPDATE (M01 password login quota; HMAC keys only, no DELETE) |
| client_login_failures | SELECT, INSERT, UPDATE, DELETE (wrong-password counter per phone and per client address with progressive lock; HMAC keys only; a correct login deletes the phone row, old rows are pruned) |
| account_delete_limits | SELECT, INSERT, UPDATE (P5-6a account deletion quota; HMAC keys only, no DELETE) |
| client_device_keys | SELECT, INSERT, UPDATE (M01-ANDROID: UPDATE only sets `revoked_at`; a trigger refuses every other column change; no DELETE) |
| client_device_challenges | SELECT, INSERT, UPDATE (UPDATE is `consumed_at` and `FOR UPDATE`; expired rows are removed only by the cleanup credential below) |
| client_device_registration_grants | SELECT, INSERT, UPDATE (UPDATE is the one-use `consumed_at`; no DELETE) |
| client_device_bindings | SELECT, INSERT, UPDATE (UPDATE only sets `deactivated_at`; a trigger refuses every other column change; no DELETE) |
| client_device_key_links | SELECT, INSERT, UPDATE (contract11 section 8: UPDATE only sets `detached_at`, once; a trigger refuses any change of binding, key, user, app or `linked_at`; no DELETE) |
| client_session_bindings | SELECT, INSERT, UPDATE (UPDATE only clears `is_current`, including from the `app.sessions` revoke trigger; no DELETE) |
| client_device_request_nonces | SELECT, INSERT (the replay barrier; expired rows are removed only by the cleanup credential below) |
| sms_gateway_devices | SELECT, INSERT, UPDATE (issue #102: UPDATE is the heartbeat and the one-way revoke; pairing normally runs through the operator command; no DELETE) |
| sms_gateway_control | SELECT, INSERT, UPDATE (issue #102: the single kill-switch row, written by the operator command; the API only reads it; no DELETE) |
| sms_jobs | SELECT, INSERT, UPDATE (issue #102: UPDATE is claim, acknowledgement, lease/expiry and erasing the sealed message; no DELETE) |
| menu_categories | SELECT, INSERT, UPDATE (M02: the Administration web creates and changes dish groups; the dish paths only `FOR SHARE` them; no DELETE, a group is never deleted) |
| menu_images | SELECT, INSERT, UPDATE, DELETE (M02-MON: immutable rows; UPDATE only because `FOR SHARE` needs it; DELETE only for the OD-2 janitor, which removes pictures no dish uses 24 h after upload; the dish foreign key still protects used pictures) |
| menu_items | SELECT, INSERT, UPDATE (M02-MON: the dish edit, hide/show and the soft delete are UPDATEs; no DELETE) |
| menu_item_revisions | SELECT, INSERT, UPDATE (Dish content submitted for moderation; a review decision or a replaced pending revision is an UPDATE; no DELETE, rows go only with their dish) |
| menu_moderation_terms | SELECT, INSERT, DELETE (Banned and watched terms that Admin adds and removes) |
| system_settings | SELECT, INSERT, UPDATE (Owner decision 2026-10-14: the SYSTEM-managed switches; UPDATE is the version-checked change and `FOR UPDATE`; no DELETE) |
| system_setting_changes | SELECT, INSERT (the append-only change log: old value, new value, actor, time) |
| driver_bank_accounts | SELECT, INSERT, UPDATE (M03: the one bank account of a Shipper; every change is an UPDATE that resets the verification; no DELETE) |
| driver_events | SELECT, INSERT (M03: the append-only history of a Shipper: who, when, what, why) |
| shipper_wallet_parameters | SELECT, UPDATE (M03: minimum top-up and withdrawal per request; the two rows are seeded by the migration, the runtime only changes their value) |
| shipper_wallet_parameter_changes | SELECT, INSERT (M03: the append-only change log of those two values) |
| customers | SELECT, INSERT, UPDATE (M05: one row per user, created once by the service; UPDATE only because the address writes lock it `FOR UPDATE`; no DELETE) |
| customer_addresses | SELECT, INSERT, UPDATE (M05: add, edit, set default and the soft delete are all UPDATEs; no DELETE, an address is never removed) |
| driver_wallets | SELECT, INSERT, UPDATE (M04-A1/B2.2b: the zero wallet of a Shipper, created once; UPDATE only moves the balance together with its ledger row in the TOPUP posting; no DELETE; never deleted) |
| wallet_ledger_entries | SELECT, INSERT (M04-A1/B2.2b: the append-only money ledger; INSERT only for the TOPUP posting, whose source gate refuses every other kind; no UPDATE, no DELETE) |
| wallet_holds | SELECT, INSERT, UPDATE (M04-A2 / M07: a COMMISSION hold per delivery assignment, ACTIVE then CAPTURED or RELEASED once; the hold gate refuses any other source; never deleted) |
| system_owned_bank_accounts | SELECT, INSERT, UPDATE (M04-B2.2a/b: SYSTEM adds a receiving account, always created not receiving, and switches receiving on or off; no DELETE) |
| company_profile_history | SELECT, INSERT (company versions, no runtime edits or deletion) |
| compliance_rules | SELECT, INSERT (compliance history, no runtime edits or deletion) |
| compliance_tasks | SELECT, INSERT (compliance history, no runtime edits or deletion) |
| compliance_reminders | SELECT, INSERT (compliance history, no runtime edits or deletion) |
| compliance_receipts | SELECT, INSERT (compliance history, no runtime edits or deletion) |
| company_documents | SELECT, INSERT (compliance history, no runtime edits or deletion) |
| company_document_decisions | SELECT, INSERT (compliance history, no runtime edits or deletion) |
| admin_finance_grants | SELECT, INSERT, UPDATE (M04-B2.2a: SYSTEM gives and takes back each finance right of an ADMIN; default deny; never deleted) |
| wallet_topup_requests | SELECT, INSERT, UPDATE (M04-B2.1: the Shipper creates a PENDING request and cancels it; no DELETE; a request never moves money) |
| wallet_bank_transactions | SELECT, INSERT (M04-B1/B2.2b: the shared registry of bank transactions, append-only; written once per bank transaction in the Admin confirmation) |
| wallet_topups | SELECT, INSERT (M04-B1/B2.2b: money confirmed as received, append-only; it cannot commit without its ledger credit) |
| wallet_withdrawals | SELECT, INSERT, UPDATE (M04-C: a withdrawal request with its immutable bank snapshot; the guard trigger allows only the state machine PENDING, PROCESSING, RECONCILIATION, PAID, CANCELLED; never deleted) |
| wallet_withdrawal_events | SELECT, INSERT (M04-C: the append-only trail of every withdrawal transition; no bank detail) |
| wallet_withdrawal_evidence_voids | SELECT, INSERT (Append-only marks of outgoing records voided during reconciliation; the record itself and its transaction id stay) |
| sepay_transfer_inbox | SELECT, INSERT, UPDATE (M04 SePay step 1: the verified webhook inbox; the runtime records each event and sets its outcome; no DELETE, a trigger refuses it) |
| sepay_reconciliation_cursor | SELECT, UPDATE (M04 SePay step 2: the one cursor row of the 15-minute reconciliation; the migration seeds it; no INSERT, no DELETE) |
| wallet_commission_policies | SELECT, INSERT (M04-C: append-only versions of the commission per delivery; an assignment snapshots the amount when accepted) |
| shop_wallets | SELECT, INSERT, UPDATE (Shop wallet 2026-12-06: created at zero, moved only by the monthly settlement and the top-up; never deleted) |
| shop_wallet_ledger_entries | SELECT, INSERT (Shop wallet ledger: TOPUP, MONTH_DEBIT, WITHDRAW_DEBIT and WITHDRAW_REFUND, append-only) |
| shop_wallet_topup_requests | SELECT, INSERT, UPDATE (Shop top-up request, PENDING then CONFIRMED once) |
| shop_wallet_topups | SELECT, INSERT (Shop money received (append-only)) |
| einvoice_jobs | SELECT, INSERT, UPDATE (E-invoice job per top-up: queued once, then its state and invoice number; never deleted) |
| topup_invoice_buyers | SELECT, INSERT, DELETE (Buyer details a payer gave on a top-up request for the e-invoice; deleted when the account is erased) |
| shop_fee_accruals | SELECT, INSERT (One platform fee per completed order (append-only)) |
| shop_wallet_settlements | SELECT, INSERT (One monthly settlement per shop and month (append-only)) |
| shop_wallet_arrears_payments | SELECT, INSERT (Arrears paid out of a top-up, one per top-up (append-only)) |
| shop_promo_buckets | SELECT, INSERT, UPDATE (Monthly shop promotion, created lazily, only raised by use) |
| shop_debt_reminder_state | SELECT, INSERT, UPDATE (Last debt reminder level notified per shop wallet; written in the transaction of the fee accrual, settlement or top-up; never deleted by the application) |
| shop_bank_accounts | SELECT, INSERT, UPDATE (Shop payout account 2026-12-07: written only after the owner's SMS code; UNVERIFIED until the holder matches the owner or an Administrator decides; never deleted) |
| shop_bank_rejections | SELECT, INSERT (remembers a shop bank account an Administrator rejected so saving it again never approves it by the holder name; never updated or deleted) |
| shop_wallet_withdrawals | SELECT, INSERT, UPDATE (Shop withdrawal request with an immutable bank snapshot; PENDING, PROCESSING, RECONCILIATION, then PAID or CANCELLED; never deleted) |
| shop_wallet_withdrawal_events | SELECT, INSERT (Trail of every transition of a shop withdrawal (append-only)) |
| shop_wallet_withdrawal_payouts | SELECT, INSERT (The outgoing bank transfer of a shop withdrawal; its identity is claimed once system-wide (append-only)) |
| shop_wallet_withdrawal_payout_voids | SELECT, INSERT (Append-only marks of shop payouts voided during reconciliation; the payout itself and its transaction id stay) |
| shipper_promo_buckets | SELECT, INSERT, UPDATE (Monthly Shipper promotion, created lazily, only raised by use) |
| driver_promo_usages | SELECT, INSERT (What the Shipper promotion paid per assignment (append-only)) |
| shipper_promo_refunds | SELECT, INSERT (Monthly Shipper refund of promotion, one row per Shipper and month (append-only)) |
| wallet_bank_transaction_claims | SELECT, INSERT (One owner per bank transaction across Shipper and shop credits; written by triggers (append-only)) |
| wallet_fee_parameters | SELECT, UPDATE (Promotion amounts, shop fee per order and shop top-up minimum; seeded by the migration) |
| wallet_fee_parameter_changes | SELECT, INSERT (Append-only change log of the fee parameters) |
| shipping_fee_policy_versions | SELECT, INSERT (M06-A: one immutable row per applied fee table; a trigger refuses UPDATE, DELETE and TRUNCATE) |
| shipping_fee_policy_drafts | SELECT, UPDATE (M06-A: the one seeded draft row; UPDATE is the version-checked save/clear and `FOR UPDATE`; never deleted) |
| shipping_eligibility_parameters | SELECT, UPDATE (M06-B/C: the one seeded row of limits; UPDATE is the version-checked change and `FOR UPDATE`; never deleted) |
| shipping_eligibility_parameter_changes | SELECT, INSERT (M06-B/C: the append-only change log; a trigger refuses UPDATE, DELETE and TRUNCATE) |
| shipping_fee_agreements | SELECT, INSERT, UPDATE (M06 v1.1: one fee agreement per delivery; UPDATE is the service's version-checked step under `FOR UPDATE`; never deleted) |
| shipping_fee_agreement_events | SELECT, INSERT (M06 v1.1: the append-only log of who proposed, countered, accepted or rejected which amount) |
| deliveries | SELECT, INSERT, UPDATE (M07: the delivery request and its state; a trigger refuses DELETE and any move off the state graph) |
| delivery_assignments | SELECT, INSERT, UPDATE (M07: one Shipper's hold on a delivery; ACTIVE at most once per delivery; never deleted) |
| delivery_events | SELECT, INSERT (M07: the append-only history of a delivery) |
| delivery_incidents | SELECT, INSERT, UPDATE (M07: the goods-custody incident of a failed delivery; closed once; never deleted) |
| delivery_tracking_links | SELECT, INSERT, UPDATE (#221: public tracking links; updated on revoke/re-issue; never deleted) |
| shop_public_ids | SELECT (public shop number; immutable after creation, new rows allocated by a SECURITY DEFINER trigger) |
| shop_display_counters | SELECT (per-shop serial; only the database allocation function may change it) |
| shop_display_numbers | SELECT (public order and direct-delivery aliases; populated through a trigger, never rewritten) |
| customer_carts | SELECT, INSERT, UPDATE, DELETE (M10: the customer's working cart; replaced or cleared, never history) |
| orders | SELECT, INSERT, UPDATE (M10: a food Order moves along its status graph; never deleted) |
| order_items | SELECT, INSERT, UPDATE (M10: lines written once; only the shop's edit columns change; never deleted) |
| order_events | SELECT, INSERT (M10: the append-only history of an Order) |
| order_chat_messages | SELECT, INSERT, DELETE (#191: text messages of an order or direct delivery; never updated; deleted only by the retention job) |
| order_chat_holds | SELECT, INSERT, UPDATE (#191: evidence hold on one chat; released once, never deleted) |
| address_change_requests | SELECT, INSERT, UPDATE (#218: address change requests for confirmed orders and direct deliveries; never deleted) |
| route_snapshots | SELECT, INSERT (P6-2 #294: immutable route snapshot of a checkout quote; a trigger refuses UPDATE, DELETE and TRUNCATE; the only delete is the retention function app.purge_unreferenced_route_snapshots, EXECUTE only, see 03-runtime-function-grants.sql) |
| order_timeout_policy | SELECT, UPDATE (M10/M07: current versioned stage policy) |
| order_timeout_policy_changes | SELECT, INSERT (append-only policy history) |
| order_parameters | SELECT, UPDATE (M07: fee-answer time configured by SYSTEM) |
| order_parameter_changes | SELECT, INSERT (append-only parameter history) |
| otp_policy | SELECT, UPDATE (#117: SYSTEM-configured SMS OTP limits, one row) |
| otp_policy_changes | SELECT, INSERT (#117: append-only history) |
| otp_ip_requests | SELECT, INSERT, DELETE (#117: per-IP OTP counter, HMAC only) |
| cancellation_transitions | SELECT, INSERT (append-only cancellation before/after facts) |
| shipper_latest_locations | SELECT, INSERT, UPDATE (M14/M07: the one latest position of each Shipper, replaced in place; no trail) |
| notification_push_tokens | SELECT, INSERT, UPDATE (M08: the push token of one session; ended (never deleted) when the session ends or the token is replaced) |
| notification_config | SELECT, INSERT, UPDATE (M08: the single settings row (channel, retention, retry); SYSTEM changes it through the Administration) |
| notification_broadcasts | SELECT, INSERT, UPDATE (M08: preserves the batch checkpoint and idempotent receipt for a SYSTEM announcement) |
| notifications | SELECT, INSERT, UPDATE, DELETE (M08: the inbox; read marks and the refreshed new-offers card are UPDATEs; DELETE only by the retention purge after the total window) |
| notification_pushes | SELECT, INSERT, UPDATE, DELETE (M08: one push attempt per notification with its retry state; DELETE only with its notification by the retention purge) |
| notification_consumed_events | SELECT, INSERT, DELETE (M08: outbox event ids already consumed (dedupe); old ids are deleted by the retention pass; plus a column grant on outcome only, `GRANT UPDATE (outcome)`, so an event older than 24 hours can be marked) |
| notification_reminders | SELECT, INSERT, UPDATE, DELETE (M08: due reminders from M07 events, resolved once; resolved rows are deleted by the retention pass) |
| notification_offer_rounds | SELECT, INSERT, DELETE (M08: one row per Shipper, delivery and search round (at most one push); old rows are deleted by the retention pass) |
| notification_settings | SELECT, INSERT, UPDATE (M08: the account's own notification settings per app) |
| ops_config | SELECT, INSERT, UPDATE (M13: the single settings row (thresholds, retention, Discord switch and the sealed webhook); SYSTEM changes it through the Administration; never deleted) |
| ops_admin_scopes | SELECT, INSERT, UPDATE (M13: which ADMIN may view or handle incidents; default deny; never deleted) |
| ops_incidents | SELECT, INSERT, UPDATE, DELETE (M13: one open incident per fingerprint; DELETE only by the retention pass after the incident window) |
| ops_events | SELECT, INSERT, DELETE (M13: the append-only operations log and incident timeline; a trigger refuses UPDATE and any DELETE outside the retention pass) |
| ops_checks | SELECT, INSERT, UPDATE (M13: the latest state of each check; UPDATE replaces it in place) |
| ops_metrics | SELECT, INSERT, DELETE (M13: raw measurements; DELETE only by the retention pass after folding them into the hourly rows) |
| ops_metrics_hourly | SELECT, INSERT, DELETE (M13: hourly aggregates; DELETE only by the retention pass) |
| ops_notifications | SELECT, INSERT, UPDATE, DELETE (M13: the Discord messages and their real outcome; DELETE only by the retention pass with their incident) |
| ops_maintenance | SELECT, INSERT, UPDATE (M13: scoped maintenance windows; UPDATE only cancels one; never deleted) |
| ops_gateway_telemetry | SELECT, INSERT, UPDATE (M13: what the gateway phone reported besides the heartbeat (battery, charging, SIM state, results waiting); replaced in place) |
| ops_ingest_keys | SELECT, INSERT, UPDATE (M13: hashed credentials of the probe, backup job and deploy pipeline; revoked, never deleted) |
| ops_releases | SELECT, INSERT, UPDATE (M13: the release catalogue; UPDATE is the version-checked publish or withdraw; never deleted) |
| ops_version_reports | SELECT, INSERT, UPDATE (M13: the version each device or service last reported; replaced in place) |
| ops_deploys | SELECT, INSERT, UPDATE (M13: the deploy history reported by the pipeline; UPDATE closes a running deploy; never deleted) |
| ops_backup_reports | SELECT, INSERT, DELETE (M13: backup and restore-test results reported by their jobs; DELETE only by the retention pass) |
| reviews | SELECT, INSERT, UPDATE (M11: a rating is written once; only its hidden state changes (guard trigger); never deleted) |
| review_moderations | SELECT, INSERT (M11: hide / restore with reason; append-only) |
| review_replies | SELECT, INSERT, UPDATE (M11: the shop reply (one per rating, updated with a version); never deleted) |
| review_reply_history | SELECT, INSERT (M11: earlier reply texts; append-only) |
| complaints | SELECT, INSERT, UPDATE (M11: one file per issue; status moves by the Administration; never deleted) |
| complaint_messages | SELECT, INSERT (M11: the thread (submitter, parties, support, internal notes); append-only) |
| complaint_attachments | SELECT, INSERT, UPDATE, DELETE (M11: evidence pictures; attached to a file once; #261: DELETE only by the orphan-picture janitor for an unattached picture older than 24 h, the row guard refuses any other) |
| complaint_reconsiderations | SELECT, INSERT, UPDATE (M11: a request to review a closed file and its decision; never deleted) |
| complaint_adjustments | SELECT, INSERT, UPDATE (M11: result and commission adjustments; the finance posting state is updated; never deleted) |
| wallet_adjustments | SELECT, INSERT (M04: the refund / extra charge of a commission decided by M11; append-only, one ledger row each; the ledger row itself is written through the existing wallet_ledger_entries grant) |
| account_deletion_requests | SELECT, INSERT (Owner order 2026-11-23: the one-time erasure request after an OTP; anonymize_app_user uses it up; no UPDATE/DELETE for the app) |
| report_export_jobs | SELECT, INSERT, UPDATE (M12-E: export jobs; never deleted, a trigger refuses it) |
| report_export_files | SELECT, INSERT, DELETE (M12-E: the bytes of an export; removed when the file expires) |
| backup_records | SELECT (M12-F: written by the backup job with the owner role; the application only reads it; never deleted) |
| restore_requests | SELECT, INSERT, UPDATE (M12-F: SYSTEM's request to restore a verified backup, cancelled by SYSTEM, moved on by an operator; never deleted, the application never performs a restore) |
| backup_jobs | SELECT, INSERT (M12-F: "Sao lưu ngay" queues one job; the backup job moves it on with the owner role; never deleted) |
| ops_online_snapshots | SELECT, INSERT, DELETE (#241: the 15-minute count of Online Shippers; inserted by the snapshot runtime, pruned after the retention window) |
| ops_anomaly_cases | SELECT, INSERT, UPDATE (#242: flag-only review cases; never deleted, never changes an account) |
| ops_anomaly_case_events | SELECT, INSERT (#242: append-only trail of a case) |
| ops_anomaly_settings | SELECT, UPDATE (#242: one seeded row of thresholds, changed by SYSTEM with a reason) |
| business_finance_requests | SELECT, INSERT, UPDATE |
| business_finance_reads | SELECT, INSERT, UPDATE |
| business_push_subscriptions | SELECT, INSERT, UPDATE |
| business_push_jobs | SELECT, INSERT, UPDATE |
| business_discord_jobs | SELECT, UPDATE |
| business_finance_messages | SELECT, INSERT |
| business_bank_receipts | SELECT, INSERT |
| shop_finance_policy | SELECT, UPDATE |
| shop_entitlement_grants | SELECT, INSERT |
| market_listings | SELECT, INSERT, UPDATE |
| market_orders | SELECT, INSERT, UPDATE |
| market_marks | SELECT, INSERT, UPDATE, DELETE |
| market_delivery_links | SELECT, INSERT |
| market_catalog | SELECT |
| market_order_state | SELECT |
| market_events | SELECT, INSERT |
| daily_active_users | SELECT, INSERT |

**Permanent account deletion (Owner decision 2026-10-14).** The runtime role has no `DELETE` on any account table. The only way an account is removed is the function `app.purge_app_user(uuid)` (created by the migration, `SECURITY DEFINER`, owned by the migration role, refuses an administration account and an account with a shop or driver profile). `PUBLIC` has no `EXECUTE` on it; after the migrations run, grant it to the runtime role with `ops/selfhosted/03-runtime-function-grants.sql` (one statement: `GRANT EXECUTE ON FUNCTION app.purge_app_user(uuid) TO ship11_app;`). Without that grant a permanent delete answers 503 and nothing is deleted.

```sql
-- example shape, repeat per row of the table above
GRANT SELECT, INSERT, UPDATE ON app.users TO ship11_app;
```

**Device cleanup (M01-ANDROID).** The runtime role has no `DELETE` on any `client_device_*` table, and cleanup is never reachable
through an account API. The backend runs it every ten minutes through `app.purge_expired_client_device_proofs(batch)`, a
`SECURITY DEFINER` function that removes only rows of `client_device_challenges` and `client_device_request_nonces` expired for more
than an hour, at most 5000 per table per call; the runtime role needs `EXECUTE` on it
(`ops/selfhosted/03-runtime-function-grants.sql`). Registration grants are kept: a replay of a committed
login presents the same, already consumed, token inside the idempotency replay window.

This matrix is derived from reading the source (static analysis), not from running the application against a
restricted role. **D4 must verify it** by exercising the real endpoints. Row locks (`FOR UPDATE/SHARE`) need UPDATE,
and `ON CONFLICT (cols)` needs SELECT; a missing grant shows up as `42501`.

The same matrix is also kept as SQL in `ops/selfhosted/02-runtime-grants.sql` for the self-hosted staging database
(M00-VPS-01, `selfhosted-postgres-staging.md`). `tests/deploy/selfhosted-grants.test.mjs` fails when the two differ or
when either stops matching the tables the migrations create: a new table needs its row in BOTH places in the same change.

Verification queries (run as admin; expected result: no access / not exposed):

```sql
SELECT has_schema_privilege(r, 'app', 'USAGE') FROM unnest(ARRAY['anon','authenticated','service_role']) r;  -- all false
SHOW pgrst.db_schemas;   -- or Dashboard → API settings: schema "app" must not be an exposed schema
```

### Administration authentication (M01-D-LOGIN)

The administration web login is **off by default** (`ADMIN_AUTH_ENABLED` unset or `false`: no route is mounted and no
admin variable is read). The account-origin migration changes `app.users` (`phone_verified_at` becomes nullable, a new
`account_origin` column defaults to `PHONE_VERIFIED`), so apply the migrations **before** deploying the code that reads
it. The rows of the table above for `admin_*` are likewise derived from reading the source and must be verified in D4.

Two operator commands run from a controlled machine, never from Render and never at build or start. They use the
**migration** credential and the same target rules as `db:migrate:remote` (`APP_ENV=staging`, `MIGRATION_DATABASE_URL`,
`DATABASE_URL`, a CA variable, `MIGRATION_CONFIRM_TARGET`) plus the limiter key variables, set in the shell only:

1. `ADMIN_RATE_LIMIT_HMAC_KEY` (base64, 32 random bytes) and `ADMIN_RATE_LIMIT_KEY_ID`. The same pair must be set on the
   Render service when `ADMIN_AUTH_ENABLED=true`; the service refuses to start if it differs from the stored one.
2. `npm run admin-auth:init-limit-config` - writes the limiter configuration row once; a second run with the same key
   says `unchanged`, a different key is refused.
3. `npm run admin-auth:bootstrap-system` - creates the single SYSTEM account. The credentials come from **standard
   input only**, as one JSON object `{"phone": "...", "password": "..."}` (no argument, no environment variable). Feed it
   from a protected file that you delete afterwards, for example `npm run admin-auth:bootstrap-system < /secure/path`.
   The command prints one fixed word (`created` / `unchanged`) or one refusal code, never the phone, password or ids.

Do not run step 3 until the owner has approved the account; there is no recovery path in this slice (a lost password or
authenticator on the only SYSTEM account needs a separate, reviewed procedure).

M01-D-ADMIN-1B (ADMIN invitations) adds, when `ADMIN_AUTH_ENABLED=true`:

- `ADMIN_ACTIVATION_ORIGIN` - **required**; must be exactly one of `ADMIN_AUTH_ALLOWED_ORIGINS`. The service refuses to
  start when it is missing or not allowed (it never picks an origin by itself). Activation links are
  `<origin>/activate#t=<token>`; the token is shown once to the SYSTEM administrator and only its SHA-256 is stored.
- `ADMIN_INVITATION_TTL_HOURS` - optional, integer 1..168, default 72. It applies to NEW invitations only (snapshotted
  into `expires_at`); a change never extends an existing invitation.
- The table `admin_sensitive_operations` (grant row above). Apply the migration before deploying the code that uses it.

M01-D-ADMIN-1C (account activation) adds, **off by default** (`ADMIN_ACTIVATION_ENABLED` unset or `false`: no route is mounted):

- Three migrations (activation tables, limiter kinds, membership origin guard) and the four tables with the grant rows above. Apply the migrations **before** deploying the code that uses them. The grant of `admin_memberships` gains `INSERT`.
- `ADMIN_ACTIVATION_ENABLED=true` needs `ADMIN_AUTH_ENABLED=true` and an **explicit** `ADMIN_ACTIVATION_OTP_MODE`. There is no real SMS adapter yet, so `SMS` refuses startup; `FAKE` and `TEST_DISPLAY` are accepted **only** with `APP_ENV` of `development` or `test` and never in staging/production, and nothing falls back to a test provider.
- Optional: `ADMIN_ACTIVATION_OTP_PROVIDER_TIMEOUT_MS` (500..30000, default 8000) and `ADMIN_ACTIVATION_OTP_PROMOTE_GRACE_MS` (1000..60000, default 10000). The section 7 TTLs and thresholds are optional variables whose defaults ARE the approved section 7 values (`ADMIN_ACTIVATION_ATTEMPT_TTL_SECONDS` 1800, `…_OTP_TTL_SECONDS` 300, `…_OTP_RESEND_COOLDOWN_SECONDS` 60, `…_PASSWORD_DEADLINE_SECONDS` 600, `…_OTP_SEND_LIMIT` 5, `…_OTP_SEND_WINDOW_SECONDS` 3600, `…_REQUEST_LIMIT` 30, `…_REQUEST_WINDOW_SECONDS` 60, `…_LINK_FAILURE_LIMIT` 10, `…_LINK_FAILURE_WINDOW_SECONDS` 900, `…_LINK_FAILURE_LOCK_SECONDS` 900, `…_TOTP_FAILURE_WINDOW_SECONDS` 900, `…_TOTP_FAILURE_LOCK_SECONDS` 900). Leave them unset unless the Owner changes a value. An invalid value stops startup naming the variable only. The wrong-code limits (OTP 5, TOTP 5) are fixed by the database schema and are not variables.
- Down migration B refuses to run while activation limiter buckets exist (by design): clear them with the operator procedure first.
- `ADMIN_ACTIVATION_PHONE_VERIFICATION_MODE` (optional; unset = `REQUIRED`, the OTP step). `DISABLED_TEST` is a **local test mode only**: it needs `APP_ENV` `development` or `test`, a loopback `HOST`, `ADMIN_AUTH_ENABLED=true` and `ADMIN_ACTIVATION_ENABLED=true`, and **staging/production refuse startup with it**. Do not set it in Render/staging. It needs the migration `1792800000000_add-admin-activation-phone-verification-mode` (apply before the code, like the others). This text does not claim that any environment is deployed with it.

### Customer schema (M01.02)

Migration `1792540800000_create-customer-profiles-consents` adds `app.customer_profiles` and `app.user_consents`, accepts the
storage role `CUSTOMER` (the role CHECK was already open) and backfills ordinary phone-verified accounts. **Not applied to
any remote database by this package**; the Owner decides when. Procedure when the time comes:

1. Apply the migration with `db:migrate:remote` **before** deploying code that uses the participant. The legacy `/auth`
   routes ignore `CUSTOMER`, so old code keeps working against the new schema.
2. The migration refuses to run (message starting `M01.02 prerequisite failed:`) when `app.users`, `app.user_roles`,
   `app.admin_memberships`, `users.account_origin` or the role CHECK are not what it expects. That is schema drift:
   stop and report it (issue #49); never mask it with `IF EXISTS` or a hand-made enum.
3. Grant the runtime role exactly the two new rows of the table above, as admin:

```sql
GRANT SELECT, INSERT, UPDATE ON app.customer_profiles TO ship11_app;
GRANT SELECT, INSERT ON app.user_consents TO ship11_app;
```

4. Backfill report (counts only, no phone, name or id), read-only:

```sql
SELECT (SELECT count(*) FROM app.user_roles WHERE role = 'CUSTOMER')   AS customer_roles,
       (SELECT count(*) FROM app.customer_profiles)                    AS profiles,
       (SELECT count(*) FROM app.customer_profiles WHERE full_name IS NOT NULL) AS named_profiles,
       (SELECT count(*) FROM app.user_consents)                        AS consents;
```

   The migration also prints one `NOTICE` with `users / eligible / excluded / customer_roles_inserted /
   customer_profiles_inserted`. Eligible means `account_origin = 'PHONE_VERIFIED'`, `phone_verified_at` set and **no**
   `app.admin_memberships` row. Backfilled profiles have `full_name = NULL` (no driver name is copied) and no consent is
   invented. Re-running the backfill adds nothing and overwrites nothing.
5. Consents are append-only: a trigger refuses `UPDATE` and `DELETE` for every role, and the runtime has no `TRUNCATE`.
   A wrong consent row is corrected forward by a new migration or a reviewed one-off by the schema owner, never by the
   application.
6. **Never run the Down migration on a remote database.** It refuses while a consent or a named/edited profile exists;
   the fix for a defect is a new forward migration.

## 4. Migration procedure

Run from a controlled machine, never from Render, never at build or start.

1. Check out the exact reviewed commit SHA; `npm ci`; `npm run build` (the tool loads `apps/backend/dist`).
2. Set in the shell only (never a file): `APP_ENV=staging`; `MIGRATION_DATABASE_URL` (migrator role); `DATABASE_URL`
   (runtime role — **required**, used only to prove the split); one of `DB_SSL_CA`/`DB_SSL_CA_FILE`; and
   `MIGRATION_CONFIRM_TARGET=<pooler host>:5432/postgres/<project ref>`. Both URLs must be the **session pooler on
   port 5432** with user names `<role>.<project ref>`; the host name alone does not identify a project on a shared
   pooler, which is why the project ref and port are part of the typed target.
3. `npm run db:migrate:remote` — default is a **read-only check**: prints applied / pending / unknown migration names
   and counts.
4. `npm run db:migrate:remote -- --apply` — applies pending migrations with the tool lock kept. It refuses, before
   creating any database client, when: not staging/production; either URL missing, malformed, not port 5432 (6543 and
   every other port are refused), or without a `<role>.<project ref>` user name; the two URLs differ in host, port,
   database or project ref; both URLs use the same role; TLS settings are unmet; the typed target does not match.
   After connecting it refuses when PostgreSQL < 17, when schema `app` is missing, or when the database history
   contains a migration **name** this checkout does not have.
5. Record the printed names/counts, the commit SHA and the time in the evidence. Never paste URLs or errors that may
   contain them.

`npm run db:migrate` refuses `APP_ENV=staging|production`.

## 5. Deploy on Render (manual, after the Owner accepted the issue #49 PR)

1. Dashboard → New → Blueprint → select the repo; review the plan (one Free web service).
2. Enter secret values: `DATABASE_URL` (runtime role), `DB_SSL_CA`, `AUTH_OTP_HMAC_SECRET`, `CRYPTO_ACTIVE_KEY_ID`,
   `CRYPTO_KEYRING`, `ADMIN_RATE_LIMIT_HMAC_KEY`, `ADMIN_AUTH_ALLOWED_ORIGINS` and
   `ADMIN_ACTIVATION_ORIGIN` (§8, §9). Never the migration credential.
3. Manual deploy of the exact commit whose migrations were applied in §4.
4. Success = `/v1/health/ready` returns 200 (database reachable over verified TLS). 503 means the database is not
   reachable or TLS verification failed; the log shows safe codes only.
5. Free tier spins down when idle; the first request after a spin-down is slow (cold start plus TLS/auth, bounded by
   `DB_CONNECT_TIMEOUT_MS=5000`).

## 6. Rollback

- Application: manual redeploy of the previous known-good commit in Render.
- Database: **fix forward** with a new migration. Never run `down`, never reset the database, never drop schema `app`.
- A migration that was applied remotely is **never edited**; this is a rule for people, not something the tool
  enforces. The tool compares migration **names** only: it detects a database history that contains a name this
  checkout does not know. It stores and compares **no checksum**, so it does **not** detect a migration file whose
  content was changed after it was applied. Checksum verification is not implemented in D1.

## 7. Not verified yet (remote unknowns)

These could not be checked from the build environment (no outbound access to the vendors' documentation or to the
real services). Each must be confirmed in D2/D4 or at first manual deploy:

- Supavisor accepting the `statement_timeout` startup parameter the pool sends.
- The pooler certificate chain/SAN matching the pooler host name with the downloaded CA.
- `npx --yes npm@11.9.0 ...` in the Render build.
- `autoDeployTrigger: "off"` is confirmed as a Blueprint key in Render's official Blueprint specification
  (https://render.com/docs/blueprint-spec). That confirms one key only; it is **not** a validation of the whole
  Blueprint by Render's tooling.
- Render region choice (`singapore` is a proposal; cannot be changed after creation).
- Official Render Blueprint validation (`render blueprints validate`) — **not performed**; only the repository's
  structural check (`npm run deploy:validate`) has run.
- node-pg-migrate 8.0.4 `runner` option names (`dbClient`, `migrationsSchema`, `createMigrationsSchema`) — exercised
  only by CI (`remote-migration-runner.int.spec.ts`).
- Grants matrix in §3 (static analysis only).
- The whole of §8 and §9 on a real Render service and the real Supabase project (nothing was deployed, seeded or
  migrated remotely by issue #49).

## 8. Staging fixtures (REMOVED)

Removed on 2026-11-07 (Owner decision, PR #313): the staging fixture mode, its seed command and the `AUTH_STAGING_*` variables no longer exist. Staging serves real accounts only, with OTP through the SMS gateway. A leftover `AUTH_STAGING_*` variable is ignored (it does not stop startup). Existing `STAGING_FIXTURE` rows (if any) stay in the database, are never served, and are NOT deleted by this change; the Owner decides when to remove them (check: `SELECT count(*) FROM app.users WHERE account_origin = 'STAGING_FIXTURE'`).

## 9. Admin web on the same origin (issue #49, from PR #42)

The Node process serves `apps/admin-web/dist` (built by the build command, `npm run build:admin-web`) and the API on one
origin; Render terminates HTTPS. This is required because the administration cookies are `__Host-*` cookies (Secure,
`Path=/`, no `Domain`) and the page calls the API with `credentials: 'same-origin'`.

- Enabled by `ADMIN_WEB_STAGING_ENABLED=true`, valid only for `APP_ENV=staging` **and** `ADMIN_AUTH_ENABLED=true`
  (otherwise startup stops naming the variable). `ADMIN_AUTH_ALLOWED_ORIGINS` = `["https://<service>.onrender.com"]` and
  `ADMIN_ACTIVATION_ORIGIN` = that same origin.
- Served: an explicit allowlist of built files and the exact browser routes of the frontend (`/`, `/activate`,
  `/invitations`, `/invitations/new`, `/invitations/<uuid>[/reissue|/revoke]`). Everything else is `404` with the security
  headers (CSP `default-src 'none'`, `no-store`, `nosniff`, …). `GET`/`HEAD` only (`405` otherwise). Nothing under
  `/v1` is ever answered by the hosting, including health. It is installed before the body parser.
- `ADMIN_ACTIVATION_ENABLED` stays **off** on Render: activation needs an OTP adapter that does not exist yet (the
  application refuses `SMS`, and `FAKE`/`TEST_DISPLAY` outside development/test). The `/activate` page is served, but its
  API is not exposed on staging until that adapter exists. Local activation testing uses the local HTTPS front.
- The SYSTEM administrator is created by the operator command `admin-auth:bootstrap-system` (not by this issue).

## 10. Migration history of `account_origin` (issue #49)

Two histories exist for the same column:

| History | Migrations that touch `account_origin` | Where it can exist |
|---|---|---|
| current main | `1791936000000_add-users-account-origin` then `1792627200000_allow-staging-fixture-account-origin` (after the M01.02 customer migration `1792540800000`; the timestamp was moved from `1792540800000` before it was ever applied) | fresh databases, databases migrated from main |
| D2 (PR #27) | `1791849600000_add-users-account-origin` (PHONE_VERIFIED/STAGING_FIXTURE only) | only a database that applied PR #27's branch |
| #42 | `1791849600000_…` + its own `1791936000000_…` | only a database that applied PR #42's branch |

The repository contains only the main history. The runner refuses (names an applied migration it does not know), loudly
and without changing anything, on a D2/#42 database. **Operator gate — not performed by the assistant.** To recognise
which history a REAL database has, run these **read-only** queries with the operator role and record the results in the
evidence (never paste URLs or credentials):

```sql
SELECT name FROM app.pgmigrations WHERE name LIKE '%add-users-account-origin' ORDER BY id;
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
 WHERE conrelid = 'app.users'::regclass AND conname IN ('users_account_origin_ck', 'users_origin_verified_ck');
SELECT account_origin, count(*) FROM app.users GROUP BY 1;
```

- Only `…1791936000000_add-users-account-origin` listed (or nothing, on a fresh database): the normal path, §4.
- `…1791849600000_…` is listed: the database is on the D2/#42 history. If it is a disposable staging database, recreate
  it (or drop schema `app` and the history table) and apply §4 from scratch; **any fixture or administration row in it is
  lost, so decide with the Owner first**. If it holds data that must be kept, **stop**: report to ChatGPT/Owner; a
  hand-written reconciliation of `app.pgmigrations` is an operator decision with a backup, and is outside this issue.

  For a disposable staging database whose Owner decision is "keep only the SYSTEM account", use the prepared operator tool
  and its runbook instead of a hand-written repair: [staging-db-upgrade-from-42.md](staging-db-upgrade-from-42.md)
  (`npm run staging:db-upgrade-from-42`; dry-run by default; one transaction; not executed by the assistant).
