-- Up Migration
CREATE TABLE app.topup_invoice_buyers (
  owner_kind varchar(6) NOT NULL,
  request_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  user_id uuid NOT NULL,
  buyer_type varchar(8) NOT NULL,
  name varchar(100) NOT NULL,
  national_id varchar(12),
  tax_code varchar(14),
  address varchar(200) NOT NULL,
  email varchar(100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT topup_invoice_buyers_pkey PRIMARY KEY (owner_kind, request_id),
  CONSTRAINT topup_invoice_buyers_user_fk FOREIGN KEY (user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT topup_invoice_buyers_kind_ck CHECK (owner_kind IN ('DRIVER', 'SHOP')),
  CONSTRAINT topup_invoice_buyers_type_ck CHECK (
    (buyer_type = 'personal' AND national_id IS NOT NULL AND national_id ~ '^[0-9]{12}$' AND tax_code IS NULL)
    OR (buyer_type = 'company' AND tax_code IS NOT NULL AND tax_code ~ '^([0-9]{10}|[0-9]{12}|[0-9]{10}-[0-9]{3})$' AND national_id IS NULL)
  ),
  CONSTRAINT topup_invoice_buyers_text_ck CHECK (btrim(name) <> '' AND btrim(address) <> '' AND (email IS NULL OR btrim(email) <> ''))
);
CREATE INDEX topup_invoice_buyers_owner_idx ON app.topup_invoice_buyers (owner_kind, owner_id, created_at DESC);
CREATE INDEX topup_invoice_buyers_user_idx ON app.topup_invoice_buyers (user_id);
ALTER TABLE app.einvoice_jobs ALTER COLUMN buyer_name DROP NOT NULL;
ALTER TABLE app.einvoice_jobs ALTER COLUMN buyer_phone DROP NOT NULL;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ship11_app') THEN
    GRANT SELECT, INSERT, DELETE ON app.topup_invoice_buyers TO ship11_app;
  END IF;
END;
$$;

-- Down Migration
LOCK TABLE app.topup_invoice_buyers IN ACCESS EXCLUSIVE MODE;
LOCK TABLE app.einvoice_jobs IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.topup_invoice_buyers) THEN
    RAISE EXCEPTION 'TOPUP_INVOICE_BUYERS_NOT_EMPTY';
  END IF;
  IF EXISTS (SELECT 1 FROM app.einvoice_jobs WHERE buyer_name IS NULL OR buyer_phone IS NULL) THEN
    RAISE EXCEPTION 'EINVOICE_JOBS_WITHOUT_BUYER';
  END IF;
END;
$$;
DROP TABLE app.topup_invoice_buyers;
ALTER TABLE app.einvoice_jobs ALTER COLUMN buyer_phone SET NOT NULL;
ALTER TABLE app.einvoice_jobs ALTER COLUMN buyer_name SET NOT NULL;
