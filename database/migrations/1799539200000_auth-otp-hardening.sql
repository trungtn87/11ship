-- Up Migration
ALTER TABLE app.otp_policy ADD COLUMN account_per_day integer NOT NULL DEFAULT 100;
ALTER TABLE app.otp_policy ADD COLUMN register_subnet_per_hour integer NOT NULL DEFAULT 30;
ALTER TABLE app.otp_policy ADD CONSTRAINT otp_policy_account_day_ck CHECK (account_per_day BETWEEN 1 AND 10000);
ALTER TABLE app.otp_policy ADD CONSTRAINT otp_policy_register_subnet_hour_ck CHECK (register_subnet_per_hour BETWEEN 1 AND 1000);

CREATE TABLE app.client_login_failures (
  bucket_key varchar(64) PRIMARY KEY CHECK (bucket_key ~ '^[0-9a-f]{64}$'),
  failures integer NOT NULL CHECK (failures >= 0),
  lock_rounds integer NOT NULL CHECK (lock_rounds >= 0),
  window_started_at timestamptz NOT NULL,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL
);
CREATE INDEX client_login_failures_age_idx ON app.client_login_failures (updated_at);

-- Down Migration
DROP TABLE app.client_login_failures;
ALTER TABLE app.otp_policy DROP CONSTRAINT otp_policy_register_subnet_hour_ck;
ALTER TABLE app.otp_policy DROP CONSTRAINT otp_policy_account_day_ck;
ALTER TABLE app.otp_policy DROP COLUMN register_subnet_per_hour;
ALTER TABLE app.otp_policy DROP COLUMN account_per_day;
