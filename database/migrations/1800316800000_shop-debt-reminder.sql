-- Up Migration
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_key_ck;
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN
  ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent', 'shop_withdrawal_min_vnd', 'shop_debt_cap_vnd',
   'shop_debt_reminder_enabled', 'shop_debt_reminder_level_1_vnd', 'shop_debt_reminder_level_2_vnd', 'shop_debt_reminder_level_3_vnd'));
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_reminder_enabled_ck CHECK (param_key <> 'shop_debt_reminder_enabled' OR int_value IN (0, 1));
INSERT INTO app.wallet_fee_parameters (param_key, int_value, version, updated_by, updated_at) VALUES
  ('shop_debt_reminder_enabled', 0, 1, NULL, now()),
  ('shop_debt_reminder_level_1_vnd', 0, 1, NULL, now()),
  ('shop_debt_reminder_level_2_vnd', 0, 1, NULL, now()),
  ('shop_debt_reminder_level_3_vnd', 0, 1, NULL, now());

CREATE TABLE app.shop_debt_reminder_state (
  wallet_id uuid NOT NULL,
  last_level smallint NOT NULL DEFAULT 0,
  notify_seq bigint NOT NULL DEFAULT 0,
  last_notified_at timestamptz,
  updated_at timestamptz NOT NULL,

  CONSTRAINT shop_debt_reminder_state_pkey PRIMARY KEY (wallet_id),
  CONSTRAINT shop_debt_reminder_state_wallet_fk FOREIGN KEY (wallet_id) REFERENCES app.shop_wallets (wallet_id) ON DELETE RESTRICT,
  CONSTRAINT shop_debt_reminder_state_level_ck CHECK (last_level BETWEEN 0 AND 3),
  CONSTRAINT shop_debt_reminder_state_seq_ck CHECK (notify_seq >= 0 AND notify_seq <= 9007199254740991)
);

-- Down Migration
LOCK TABLE app.shop_debt_reminder_state, app.wallet_fee_parameters, app.wallet_fee_parameter_changes IN ACCESS EXCLUSIVE MODE;
DO $latch$
DECLARE
  rows_found bigint;
BEGIN
  SELECT (SELECT count(*) FROM app.shop_debt_reminder_state)
       + (SELECT count(*) FROM app.wallet_fee_parameter_changes WHERE param_key LIKE 'shop_debt_reminder_%')
    INTO rows_found;
  IF rows_found > 0 THEN
    RAISE EXCEPTION 'SHOP_DEBT_REMINDER_DOWN_REFUSED: % reminder state or reminder parameter change row(s) exist; history is never dropped', rows_found USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$latch$;
DROP TABLE app.shop_debt_reminder_state;
DELETE FROM app.wallet_fee_parameters WHERE param_key LIKE 'shop_debt_reminder_%';
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_reminder_enabled_ck;
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_key_ck;
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN
  ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent', 'shop_withdrawal_min_vnd', 'shop_debt_cap_vnd'));
