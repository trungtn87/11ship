export const AUTH_OTP_HARDENING_MIGRATION_NAME = '1799366400000_auth-otp-hardening';

export const AUTH_OTP_HARDENING_UP_SQL = `
ALTER TABLE app.otp_policy ADD COLUMN IF NOT EXISTS account_per_day integer NOT NULL DEFAULT 100;
ALTER TABLE app.otp_policy ADD COLUMN IF NOT EXISTS register_subnet_per_hour integer NOT NULL DEFAULT 30;
CREATE TABLE IF NOT EXISTS app.client_login_failures (
  bucket_key varchar(64) PRIMARY KEY CHECK (bucket_key ~ '^[0-9a-f]{64}$'),
  failures integer NOT NULL CHECK (failures >= 0),
  lock_rounds integer NOT NULL CHECK (lock_rounds >= 0),
  window_started_at timestamptz NOT NULL,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL
);
`;

export const AUTH_OTP_HARDENING_DOWN_SQL = `
DROP TABLE IF EXISTS app.client_login_failures;
ALTER TABLE app.otp_policy DROP COLUMN IF EXISTS register_subnet_per_hour, DROP COLUMN IF EXISTS account_per_day;
`;
