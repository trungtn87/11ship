-- Up Migration
CREATE TABLE app.einvoice_jobs (
  environment varchar(16) NOT NULL,
  topup_id uuid NOT NULL,
  provider_account_id varchar(64) NOT NULL,
  source_kind varchar(16) NOT NULL,
  amount_vnd bigint NOT NULL,
  buyer_name varchar(120) NOT NULL,
  buyer_phone varchar(16) NOT NULL,
  paid_at timestamptz NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  tracking_code varchar(64),
  invoice_number varchar(32),
  pdf_url text,
  last_error varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT einvoice_jobs_pkey PRIMARY KEY (environment, topup_id),
  CONSTRAINT einvoice_jobs_environment_ck CHECK (environment IN ('SANDBOX', 'PRODUCTION')),
  CONSTRAINT einvoice_jobs_source_ck CHECK (source_kind IN ('SHIPPER_TOPUP', 'SHOP_TOPUP')),
  CONSTRAINT einvoice_jobs_state_ck CHECK (state IN ('PENDING', 'SENDING', 'SUBMITTED', 'ISSUED', 'FAILED', 'MANUAL')),
  CONSTRAINT einvoice_jobs_sent_ck CHECK (state NOT IN ('SENDING', 'SUBMITTED') OR sent_at IS NOT NULL),
  CONSTRAINT einvoice_jobs_tracking_ck CHECK (state <> 'SUBMITTED' OR tracking_code IS NOT NULL),
  CONSTRAINT einvoice_jobs_issued_ck CHECK (state <> 'ISSUED' OR invoice_number IS NOT NULL),
  CONSTRAINT einvoice_jobs_amount_ck CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991)
);
CREATE INDEX einvoice_jobs_due_idx ON app.einvoice_jobs (environment, next_attempt_at) WHERE state IN ('PENDING', 'SENDING', 'SUBMITTED');
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT SELECT, INSERT, UPDATE ON app.einvoice_jobs TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
LOCK TABLE app.einvoice_jobs IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.einvoice_jobs) THEN
    RAISE EXCEPTION 'EINVOICE_JOBS_NOT_EMPTY';
  END IF;
END;
$$;
DROP TABLE app.einvoice_jobs;
