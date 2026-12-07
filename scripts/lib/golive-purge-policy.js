'use strict';

// Go-live data purge (issue #439): the ONE place that says what is kept and what is wiped. Every table of schema app MUST appear
// in exactly one list. A table that is in none of them (a migration added after this file) makes the purge refuse to run, so a new table
// is always reviewed and classified by a person; nothing is ever wiped or kept by accident.
//
//   KEEP     configuration / infrastructure. Every row stays. Only attribution columns (created_by, updated_by ...) that point at an
//            account that is about to be deleted are moved to the SYSTEM account.
//   PARTIAL  rows that belong to SYSTEM or to the infrastructure stay (the predicate below), all other rows are deleted.
//   WIPE     test business data. Every row goes.

const SCHEMA = 'app';

const KEEP = Object.freeze([
  'service_areas',
  'admin_auth_limit_config',
  'sms_gateway_devices',
  'sms_gateway_control',
  'system_settings',
  'menu_categories',
  'shipper_wallet_parameters',
  'system_owned_bank_accounts',
  'shipping_eligibility_parameters',
  'shipping_fee_policy_versions',
  'shipping_fee_policy_drafts',
  'notification_config',
  'wallet_commission_policies',
  'wallet_fee_parameters',
  'order_timeout_policy',
  'order_parameters',
  'otp_policy',
  'shop_finance_policy',
  'ops_config',
  'ops_checks',
  'ops_ingest_keys',
  'ops_releases',
  'ops_deploys',
  'ops_anomaly_settings',
  // The cursor row is the replay boundary of the bank-transfer poller: it must survive so that wiping the inbox cannot re-import history.
  'sepay_reconciliation_cursor',
  // The rollback evidence. backup_records is never deleted (trigger) and the backup files are outside this script.
  'backup_records',
]);

// keep: SQL predicate over the table (alias-free); $1 is the SYSTEM user id. Rows where the predicate is true stay.
const PARTIAL = Object.freeze({
  users: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  user_roles: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  admin_memberships: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  admin_totp_factors: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  admin_profiles: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  admin_app_permissions: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  admin_finance_grants: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  ops_admin_scopes: { keep: 'user_id = $1', rowOwnerColumn: 'user_id' },
  // Only the challenge that a kept TOTP factor still references (PENDING enrolment); the history is wiped.
  admin_auth_challenges: {
    keep: `challenge_id IN (SELECT pending_challenge_id FROM ${SCHEMA}.admin_totp_factors WHERE user_id = $1 AND pending_challenge_id IS NOT NULL)`,
    rowOwnerColumn: 'user_id',
  },
  // Gateway / backend / web / map reports describe infrastructure and stay; reports of personal phones (FOOD, SHIP) go.
  ops_version_reports: { keep: "component NOT IN ('FOOD', 'SHIP')" },
  // Only the maintenance window that is in force while the purge runs (it is the wipe window itself); the schedule history goes.
  ops_maintenance: { keep: 'cancelled_at IS NULL AND starts_at <= now() AND ends_at > now()' },
});

const WIPE = Object.freeze([
  'account_delete_limits',
  'account_deletion_requests',
  'address_change_requests',
  'admin_activation_attempts',
  'admin_activation_otp_challenges',
  'admin_auth_limits',
  'admin_invitation_permissions',
  'admin_invitations',
  'admin_sensitive_operations',
  'admin_sessions',
  'audit_logs',
  'backup_jobs',
  'business_bank_receipts',
  'business_discord_jobs',
  'business_finance_messages',
  'business_finance_reads',
  'business_finance_requests',
  'business_push_jobs',
  'business_push_subscriptions',
  'cancellation_transitions',
  'client_device_bindings',
  'client_device_challenges',
  'client_device_key_links',
  'client_device_keys',
  'client_device_registration_grants',
  'client_device_request_nonces',
  'client_login_limits',
  'client_session_bindings',
  'complaint_adjustments',
  'complaint_attachments',
  'complaint_messages',
  'complaint_reconsiderations',
  'complaints',
  'customer_addresses',
  'customer_carts',
  'customer_profiles',
  'customers',
  'deliveries',
  'delivery_assignments',
  'delivery_events',
  'delivery_incidents',
  'delivery_tracking_links',
  'driver_bank_accounts',
  'driver_events',
  'driver_promo_usages',
  'driver_wallets',
  'drivers',
  'idempotency_records',
  'menu_images',
  'menu_items',
  'notification_broadcasts',
  'notification_consumed_events',
  'notification_offer_rounds',
  'notification_push_tokens',
  'notification_pushes',
  'notification_reminders',
  'notification_settings',
  'notifications',
  'ops_anomaly_case_events',
  'ops_anomaly_cases',
  'ops_backup_reports',
  'ops_events',
  'ops_gateway_telemetry',
  'ops_incidents',
  'ops_metrics',
  'ops_metrics_hourly',
  'ops_notifications',
  'ops_online_snapshots',
  'order_chat_holds',
  'order_chat_messages',
  'order_events',
  'order_items',
  'order_parameter_changes',
  'order_timeout_policy_changes',
  'orders',
  'otp_ip_requests',
  'otp_policy_changes',
  'outbox_events',
  'phone_verifications',
  'report_export_files',
  'report_export_jobs',
  'restore_requests',
  'review_moderations',
  'review_replies',
  'review_reply_history',
  'reviews',
  'route_snapshots',
  'sepay_transfer_inbox',
  'sessions',
  'shipper_latest_locations',
  'shipper_promo_buckets',
  'shipper_promo_refunds',
  'shipper_wallet_parameter_changes',
  'shipping_eligibility_parameter_changes',
  'shipping_fee_agreement_events',
  'shipping_fee_agreements',
  'shop_business_hours',
  'shop_display_counters',
  'shop_display_numbers',
  'shop_entitlement_grants',
  'shop_fee_accruals',
  'shop_members',
  'shop_promo_buckets',
  'shop_public_ids',
  'shop_wallet_ledger_entries',
  'shop_wallet_settlements',
  'shop_wallet_topup_requests',
  'shop_wallet_topups',
  'shop_wallets',
  'shops',
  'sms_jobs',
  'system_setting_changes',
  'user_consents',
  'verification_proofs',
  'wallet_adjustments',
  'wallet_bank_transaction_claims',
  'wallet_bank_transactions',
  'wallet_fee_parameter_changes',
  'wallet_holds',
  'wallet_ledger_entries',
  'wallet_topup_requests',
  'wallet_topups',
  'wallet_withdrawal_events',
  'wallet_withdrawals',
]);

// Attribution columns that carry a user id WITHOUT a foreign key (the FK ones are discovered from the catalog). Moved to SYSTEM too.
const SOFT_ATTRIBUTION = Object.freeze([{ table: 'ops_anomaly_settings', column: 'updated_by' }]);

function classify(table) {
  if (KEEP.includes(table)) return 'KEEP';
  if (Object.prototype.hasOwnProperty.call(PARTIAL, table)) return 'PARTIAL';
  if (WIPE.includes(table)) return 'WIPE';
  return undefined;
}

module.exports = { SCHEMA, KEEP, PARTIAL, WIPE, SOFT_ATTRIBUTION, classify };
