-- Up Migration
CREATE TABLE app.shop_bank_rejections (
  shop_id uuid NOT NULL,
  bank_code varchar(16) NOT NULL,
  account_number varchar(20) NOT NULL,
  first_rejected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT shop_bank_rejections_pkey PRIMARY KEY (shop_id, bank_code, account_number),
  CONSTRAINT shop_bank_rejections_shop_fk FOREIGN KEY (shop_id) REFERENCES app.shops (shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_bank_rejections_bank_code_ck CHECK (bank_code ~ '^[A-Z0-9]{2,16}$'),
  CONSTRAINT shop_bank_rejections_number_ck CHECK (account_number ~ '^[0-9]{6,20}$')
);
CREATE TRIGGER shop_wallet_bank_rejections_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_bank_rejections FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();

INSERT INTO app.shop_bank_rejections (shop_id, bank_code, account_number)
SELECT shop_id, bank_code, account_number FROM app.shop_bank_accounts WHERE verification_state = 'REJECTED'
ON CONFLICT DO NOTHING;

-- Down Migration
DROP TABLE app.shop_bank_rejections;
