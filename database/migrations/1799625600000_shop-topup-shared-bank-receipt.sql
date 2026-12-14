-- Up Migration
LOCK TABLE app.shop_wallet_topups, app.business_bank_receipts IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.business_bank_receipts DROP CONSTRAINT business_bank_receipts_source_kind_check;
ALTER TABLE app.business_bank_receipts ADD CONSTRAINT business_bank_receipts_source_kind_check CHECK (source_kind IN ('WALLET', 'SHOP_PAYMENT', 'SHOP_WALLET_OUT', 'SHOP_WALLET_IN'));

INSERT INTO app.business_bank_receipts (bank_id, system_account_id, canonical_transaction_id, source_kind, source_id, amount_vnd, received_at)
  SELECT bank_id, system_account_id, canonical_transaction_id, 'SHOP_WALLET_IN', topup_id, actual_amount_vnd, received_at FROM app.shop_wallet_topups
  ON CONFLICT (bank_id, system_account_id, canonical_transaction_id) DO NOTHING;

DO $report$
DECLARE
  duplicated bigint;
BEGIN
  SELECT count(*) INTO duplicated FROM app.shop_wallet_topups t
    JOIN app.business_bank_receipts r USING (bank_id, system_account_id, canonical_transaction_id)
   WHERE r.source_id <> t.topup_id;
  IF duplicated > 0 THEN
    RAISE WARNING 'SHOP_TOPUP_BANK_TRANSACTION_USED_TWICE: % existing shop top-up(s) share a bank transaction with another record; rows are left unchanged, see ops/runbooks/vps-safe-update.md', duplicated;
  END IF;
END
$report$;

CREATE FUNCTION app.shop_wallet_topups_receipt() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO app.business_bank_receipts (bank_id, system_account_id, canonical_transaction_id, source_kind, source_id, amount_vnd, received_at)
    VALUES (NEW.bank_id, NEW.system_account_id, NEW.canonical_transaction_id, 'SHOP_WALLET_IN', NEW.topup_id, NEW.actual_amount_vnd, NEW.received_at);
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_topups_receipt AFTER INSERT ON app.shop_wallet_topups FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_topups_receipt();

-- Down Migration
LOCK TABLE app.shop_wallet_topups, app.business_bank_receipts IN ACCESS EXCLUSIVE MODE;
DO $latch$
DECLARE
  rows_found bigint;
BEGIN
  SELECT count(*) INTO rows_found FROM app.business_bank_receipts WHERE source_kind = 'SHOP_WALLET_IN';
  IF rows_found > 0 THEN
    RAISE EXCEPTION 'SHOP_TOPUP_RECEIPT_DOWN_REFUSED: % shop top-up receipt(s) exist; money history is never dropped', rows_found USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$latch$;
DROP TRIGGER shop_wallet_topups_receipt ON app.shop_wallet_topups;
DROP FUNCTION app.shop_wallet_topups_receipt();
ALTER TABLE app.business_bank_receipts DROP CONSTRAINT business_bank_receipts_source_kind_check;
ALTER TABLE app.business_bank_receipts ADD CONSTRAINT business_bank_receipts_source_kind_check CHECK (source_kind IN ('WALLET', 'SHOP_PAYMENT', 'SHOP_WALLET_OUT'));
