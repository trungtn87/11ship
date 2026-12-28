
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_report') THEN
    CREATE ROLE ship11_report LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
  END IF;
END
$$;

ALTER ROLE ship11_report SET default_transaction_read_only = on;
ALTER ROLE ship11_report SET statement_timeout = '5s';

GRANT CONNECT ON DATABASE ship11_staging TO ship11_report;
GRANT USAGE ON SCHEMA app TO ship11_report;

GRANT SELECT ON app.orders TO ship11_report;
GRANT SELECT ON app.wallet_ledger_entries TO ship11_report;
GRANT SELECT ON app.wallet_topups TO ship11_report;
GRANT SELECT ON app.sepay_transfer_inbox TO ship11_report;
GRANT SELECT ON app.wallet_withdrawals TO ship11_report;
GRANT SELECT ON app.delivery_assignments TO ship11_report;
GRANT SELECT ON app.sms_jobs TO ship11_report;
GRANT SELECT ON app.sms_gateway_devices TO ship11_report;
GRANT SELECT ON app.ops_incidents TO ship11_report;
GRANT SELECT ON app.ops_backup_reports TO ship11_report;
GRANT SELECT ON app.ops_deploys TO ship11_report;
GRANT SELECT ON app.users TO ship11_report;
GRANT SELECT ON app.menu_items TO ship11_report;
GRANT SELECT ON app.menu_moderation_terms TO ship11_report;
