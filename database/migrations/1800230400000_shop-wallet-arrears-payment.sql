-- Up Migration
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_key_ck;
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN
  ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent', 'shop_withdrawal_min_vnd', 'shop_debt_cap_vnd'));
INSERT INTO app.wallet_fee_parameters (param_key, int_value, version, updated_by, updated_at) VALUES ('shop_debt_cap_vnd', 0, 1, NULL, now());

CREATE TABLE app.shop_wallet_arrears_payments (
  payment_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  topup_id uuid NOT NULL,
  amount_vnd bigint NOT NULL,
  arrears_before_vnd bigint NOT NULL,
  arrears_after_vnd bigint NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_arrears_payments_pkey PRIMARY KEY (payment_id),
  CONSTRAINT shop_wallet_arrears_payments_wallet_uq UNIQUE (payment_id, wallet_id),
  CONSTRAINT shop_wallet_arrears_payments_topup_uq UNIQUE (topup_id),
  CONSTRAINT shop_wallet_arrears_payments_wallet_fk FOREIGN KEY (wallet_id) REFERENCES app.shop_wallets (wallet_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_arrears_payments_topup_fk FOREIGN KEY (topup_id) REFERENCES app.shop_wallet_topups (topup_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_arrears_payments_amount_ck CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991),
  CONSTRAINT shop_wallet_arrears_payments_arrears_ck CHECK (arrears_before_vnd <= 9007199254740991 AND arrears_after_vnd >= 0 AND arrears_before_vnd - amount_vnd = arrears_after_vnd)
);
CREATE TRIGGER shop_wallet_arrears_payments_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_arrears_payments FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

ALTER TABLE app.shop_wallet_ledger_entries ADD COLUMN arrears_payment_id uuid;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_kind_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_delta_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_source_ck;
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_kind_ck CHECK (entry_kind IN ('TOPUP', 'MONTH_DEBIT', 'WITHDRAW_DEBIT', 'WITHDRAW_REFUND', 'ARREARS_DEBIT'));
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_delta_ck CHECK (
  delta_vnd BETWEEN -9007199254740991 AND 9007199254740991
  AND ((entry_kind IN ('TOPUP', 'WITHDRAW_REFUND') AND delta_vnd > 0) OR (entry_kind IN ('MONTH_DEBIT', 'WITHDRAW_DEBIT', 'ARREARS_DEBIT') AND delta_vnd < 0))
);
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_source_ck CHECK (
  (entry_kind = 'TOPUP' AND topup_id IS NOT NULL AND settlement_id IS NULL AND withdrawal_id IS NULL AND arrears_payment_id IS NULL)
  OR (entry_kind = 'MONTH_DEBIT' AND settlement_id IS NOT NULL AND topup_id IS NULL AND withdrawal_id IS NULL AND arrears_payment_id IS NULL)
  OR (entry_kind IN ('WITHDRAW_DEBIT', 'WITHDRAW_REFUND') AND withdrawal_id IS NOT NULL AND topup_id IS NULL AND settlement_id IS NULL AND arrears_payment_id IS NULL)
  OR (entry_kind = 'ARREARS_DEBIT' AND arrears_payment_id IS NOT NULL AND topup_id IS NULL AND settlement_id IS NULL AND withdrawal_id IS NULL)
);
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_arrears_payment_fk FOREIGN KEY (arrears_payment_id, wallet_id)
  REFERENCES app.shop_wallet_arrears_payments (payment_id, wallet_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX shop_wallet_ledger_arrears_payment_uq ON app.shop_wallet_ledger_entries (arrears_payment_id) WHERE arrears_payment_id IS NOT NULL;

CREATE FUNCTION app.shop_wallet_arrears_payment_assert(target uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  p app.shop_wallet_arrears_payments%ROWTYPE;
  debit_sequence bigint;
  debit_after bigint;
  topup_sequence bigint;
  topup_after bigint;
  wallet_arrears bigint;
  topup_xid bigint;
  epoch_base bigint;
  debits integer;
BEGIN
  SELECT * INTO p FROM app.shop_wallet_arrears_payments x WHERE x.payment_id = target;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), max(l.sequence_no), max(l.balance_after_vnd) INTO debits, debit_sequence, debit_after FROM app.shop_wallet_ledger_entries l
   WHERE l.arrears_payment_id = target AND l.entry_kind = 'ARREARS_DEBIT' AND l.delta_vnd = -p.amount_vnd AND l.wallet_id = p.wallet_id;
  epoch_base := pg_current_xact_id()::text::bigint - pg_current_xact_id()::xid::text::bigint;
  SELECT l.sequence_no, l.balance_after_vnd, t.xmin::text::bigint INTO topup_sequence, topup_after, topup_xid FROM app.shop_wallet_ledger_entries l
    JOIN app.shop_wallet_topups t ON t.topup_id = l.topup_id AND t.wallet_id = l.wallet_id
   WHERE l.topup_id = p.topup_id AND l.entry_kind = 'TOPUP' AND l.wallet_id = p.wallet_id;
  IF topup_xid IS NULL OR pg_xact_status((epoch_base + topup_xid)::text::xid8) IS DISTINCT FROM 'in progress' THEN
    topup_sequence := NULL;
  END IF;
  SELECT w.arrears_vnd INTO wallet_arrears FROM app.shop_wallets w WHERE w.wallet_id = p.wallet_id;
  IF debits <> 1 OR topup_sequence IS NULL OR debit_sequence <> topup_sequence + 1 THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: an arrears payment needs exactly one ledger debit of its amount right after the top-up credit of the same transaction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF p.amount_vnd <> LEAST(p.arrears_before_vnd, topup_after) OR debit_after <> topup_after - p.amount_vnd OR wallet_arrears IS DISTINCT FROM p.arrears_after_vnd THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: an arrears payment must equal the smaller of the arrears and the wallet after the top-up, and leave the wallet arrears as recorded' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;
CREATE FUNCTION app.shop_wallet_arrears_payment_before_insert_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  current_arrears bigint;
BEGIN
  SELECT w.arrears_vnd INTO current_arrears FROM app.shop_wallets w WHERE w.wallet_id = NEW.wallet_id FOR UPDATE;
  IF current_arrears IS NULL OR current_arrears <= 0 OR current_arrears <> NEW.arrears_before_vnd THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: an arrears payment must start from the real positive arrears of the locked wallet' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_arrears_payments_before_insert BEFORE INSERT ON app.shop_wallet_arrears_payments
  FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_arrears_payment_before_insert_trigger();
CREATE FUNCTION app.shop_wallet_arrears_payment_assert_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.shop_wallet_arrears_payment_assert(NEW.arrears_payment_id);
  RETURN NULL;
END;
$$;
CREATE FUNCTION app.shop_wallet_arrears_payment_row_assert_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.shop_wallet_arrears_payment_assert(NEW.payment_id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shop_wallet_arrears_payments_assert AFTER INSERT ON app.shop_wallet_arrears_payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_arrears_payment_row_assert_trigger();
CREATE CONSTRAINT TRIGGER shop_wallet_arrears_payment_ledger_assert AFTER INSERT ON app.shop_wallet_ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.arrears_payment_id IS NOT NULL) EXECUTE FUNCTION app.shop_wallet_arrears_payment_assert_trigger();

-- Down Migration
LOCK TABLE app.shop_wallet_arrears_payments, app.shop_wallet_ledger_entries, app.wallet_fee_parameters IN ACCESS EXCLUSIVE MODE;
DO $latch$
DECLARE
  rows_found bigint;
BEGIN
  SELECT (SELECT count(*) FROM app.shop_wallet_arrears_payments) + (SELECT count(*) FROM app.shop_wallet_ledger_entries WHERE arrears_payment_id IS NOT NULL)
       + (SELECT count(*) FROM app.wallet_fee_parameter_changes WHERE param_key = 'shop_debt_cap_vnd')
    INTO rows_found;
  IF rows_found > 0 THEN
    RAISE EXCEPTION 'SHOP_ARREARS_PAYMENT_DOWN_REFUSED: % arrears payment or debt cap change row(s) exist; money history is never dropped', rows_found USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$latch$;
DROP TRIGGER shop_wallet_arrears_payment_ledger_assert ON app.shop_wallet_ledger_entries;
DROP TRIGGER shop_wallet_arrears_payments_assert ON app.shop_wallet_arrears_payments;
DROP TRIGGER shop_wallet_arrears_payments_before_insert ON app.shop_wallet_arrears_payments;
DROP FUNCTION app.shop_wallet_arrears_payment_before_insert_trigger();
DROP FUNCTION app.shop_wallet_arrears_payment_row_assert_trigger();
DROP FUNCTION app.shop_wallet_arrears_payment_assert_trigger();
DROP FUNCTION app.shop_wallet_arrears_payment_assert(uuid);
DROP INDEX app.shop_wallet_ledger_arrears_payment_uq;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_arrears_payment_fk;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_source_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_delta_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_kind_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP COLUMN arrears_payment_id;
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_kind_ck CHECK (entry_kind IN ('TOPUP', 'MONTH_DEBIT', 'WITHDRAW_DEBIT', 'WITHDRAW_REFUND'));
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_delta_ck CHECK (
  delta_vnd BETWEEN -9007199254740991 AND 9007199254740991
  AND ((entry_kind IN ('TOPUP', 'WITHDRAW_REFUND') AND delta_vnd > 0) OR (entry_kind IN ('MONTH_DEBIT', 'WITHDRAW_DEBIT') AND delta_vnd < 0))
);
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_source_ck CHECK (
  (entry_kind = 'TOPUP' AND topup_id IS NOT NULL AND settlement_id IS NULL AND withdrawal_id IS NULL)
  OR (entry_kind = 'MONTH_DEBIT' AND settlement_id IS NOT NULL AND topup_id IS NULL AND withdrawal_id IS NULL)
  OR (entry_kind IN ('WITHDRAW_DEBIT', 'WITHDRAW_REFUND') AND withdrawal_id IS NOT NULL AND topup_id IS NULL AND settlement_id IS NULL)
);
DROP TABLE app.shop_wallet_arrears_payments;
DELETE FROM app.wallet_fee_parameters WHERE param_key = 'shop_debt_cap_vnd';
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_key_ck;
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN
  ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent', 'shop_withdrawal_min_vnd'));
