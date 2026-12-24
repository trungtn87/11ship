-- Up Migration
ALTER TABLE app.shop_wallet_topups ADD COLUMN credit_xact xid8;
ALTER TABLE app.shop_wallet_arrears_payments ADD COLUMN created_xact xid8;
ALTER TABLE app.shop_wallet_arrears_payments ADD CONSTRAINT shop_wallet_arrears_payments_one_per_xact_uq UNIQUE (wallet_id, created_xact);

CREATE FUNCTION app.shop_wallet_topups_stamp_xact() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.credit_xact := pg_current_xact_id();
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_topups_stamp_xact BEFORE INSERT ON app.shop_wallet_topups
  FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_topups_stamp_xact();

CREATE OR REPLACE FUNCTION app.shop_wallet_arrears_payment_before_insert_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  current_arrears bigint;
BEGIN
  SELECT w.arrears_vnd INTO current_arrears FROM app.shop_wallets w WHERE w.wallet_id = NEW.wallet_id FOR UPDATE;
  IF current_arrears IS NULL OR current_arrears <= 0 OR current_arrears <> NEW.arrears_before_vnd THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: an arrears payment must start from the real positive arrears of the locked wallet' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.created_xact := pg_current_xact_id();
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION app.shop_wallet_arrears_payment_assert(target uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  p app.shop_wallet_arrears_payments%ROWTYPE;
  debit_sequence bigint;
  debit_after bigint;
  topup_sequence bigint;
  topup_after bigint;
  wallet_arrears bigint;
  topup_xact xid8;
  debits integer;
BEGIN
  SELECT * INTO p FROM app.shop_wallet_arrears_payments x WHERE x.payment_id = target;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), max(l.sequence_no), max(l.balance_after_vnd) INTO debits, debit_sequence, debit_after FROM app.shop_wallet_ledger_entries l
   WHERE l.arrears_payment_id = target AND l.entry_kind = 'ARREARS_DEBIT' AND l.delta_vnd = -p.amount_vnd AND l.wallet_id = p.wallet_id;
  SELECT l.sequence_no, l.balance_after_vnd, t.credit_xact INTO topup_sequence, topup_after, topup_xact FROM app.shop_wallet_ledger_entries l
    JOIN app.shop_wallet_topups t ON t.topup_id = l.topup_id AND t.wallet_id = l.wallet_id
   WHERE l.topup_id = p.topup_id AND l.entry_kind = 'TOPUP' AND l.wallet_id = p.wallet_id;
  IF topup_xact IS DISTINCT FROM pg_current_xact_id() THEN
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
CREATE FUNCTION app.shop_wallets_paid_arrears_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.shop_wallet_arrears_payments p
              WHERE p.wallet_id = NEW.wallet_id AND p.created_xact = pg_current_xact_id()
                AND (p.arrears_before_vnd <> OLD.arrears_vnd OR p.arrears_after_vnd <> NEW.arrears_vnd)) THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: after an arrears payment the wallet arrears can only be changed by the payment that records it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallets_paid_arrears_guard BEFORE UPDATE ON app.shop_wallets
  FOR EACH ROW WHEN (OLD.arrears_vnd IS DISTINCT FROM NEW.arrears_vnd) EXECUTE FUNCTION app.shop_wallets_paid_arrears_guard();

-- Down Migration
LOCK TABLE app.shop_wallets, app.shop_wallet_topups, app.shop_wallet_arrears_payments IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER shop_wallets_paid_arrears_guard ON app.shop_wallets;
DROP FUNCTION app.shop_wallets_paid_arrears_guard();
CREATE OR REPLACE FUNCTION app.shop_wallet_arrears_payment_assert(target uuid) RETURNS void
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
CREATE OR REPLACE FUNCTION app.shop_wallet_arrears_payment_before_insert_trigger() RETURNS trigger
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
DROP TRIGGER shop_wallet_topups_stamp_xact ON app.shop_wallet_topups;
DROP FUNCTION app.shop_wallet_topups_stamp_xact();
ALTER TABLE app.shop_wallet_arrears_payments DROP CONSTRAINT shop_wallet_arrears_payments_one_per_xact_uq;
ALTER TABLE app.shop_wallet_arrears_payments DROP COLUMN created_xact;
ALTER TABLE app.shop_wallet_topups DROP COLUMN credit_xact;
