-- Up Migration
-- Shop wallet with a monthly debit of the platform fee, the monthly promotion bucket for Shippers and shops, and the fee parameters
-- (Owner decision 2026-12-06). Scope: backend only.
--
-- WHY SEPARATE SHOP TABLES (and not a generalised app.driver_wallets): the running Shipper wallet is hard-wired to driver_id (UNIQUE FK to app.drivers,
-- composite FKs from top-up requests, topups, holds, withdrawals, adjustments, and ledger-gate functions that name those tables). Making it owner-generic
-- would rewrite every constraint and trigger on live money tables. The shop wallet therefore gets its own small set of tables with the same invariants
-- (0 <= balance, ledger append-only and chained, balance = SUM(ledger), one wallet per owner, never deleted). Nothing of the Shipper wallet is changed
-- except the two functions listed in section 6, and only so that a commission can be covered by the promotion bucket.
--
-- 1. app.wallet_fee_parameters      the six amounts Web Admin edits (default 0; the shop top-up minimum 100000; the Shipper refund 100 orders and 10 percent)
-- 2. app.shop_wallets + ledger      the shop main wallet: TOPUP credit and MONTH_DEBIT (the monthly settlement)
-- 3. app.shop_wallet_topup_requests / app.shop_wallet_topups   top-up by bank transfer (SePay), same NAP transfer code shape as the Shipper's
-- 4. app.shop_fee_accruals          one row per COMPLETED order: the fee owed (a debit in the month; nothing is reserved at accept, cancel creates none)
-- 5. app.shop_wallet_settlements    one row per shop and month: how that month's debt was paid (main wallet, then promotion once, then arrears)
-- 6. promotion buckets              one bucket per owner and month (Asia/Ho_Chi_Minh), only used to pay a fee/commission, never withdrawn or topped up
--
-- Month keys are the first day of the month in Asia/Ho_Chi_Minh (a date). Buckets and settlements are created lazily by the application.
-- Every amount is bigint VND, bounded by 9007199254740991.

-- ---------------------------------------------------------------------------------------------------
-- 1. Parameters
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE app.wallet_fee_parameters (
  param_key varchar(32) NOT NULL,
  int_value bigint NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL,

  CONSTRAINT wallet_fee_parameters_pkey PRIMARY KEY (param_key),
  CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent')),
  CONSTRAINT wallet_fee_parameters_value_ck CHECK (int_value >= 0 AND int_value <= 1000000000),
  CONSTRAINT wallet_fee_parameters_topup_min_ck CHECK (param_key <> 'shop_topup_min_vnd' OR int_value >= 1),
  CONSTRAINT wallet_fee_parameters_refund_min_orders_ck CHECK (param_key <> 'shipper_promo_refund_min_orders' OR int_value >= 1),
  CONSTRAINT wallet_fee_parameters_refund_percent_ck CHECK (param_key <> 'shipper_promo_refund_percent' OR int_value <= 100),
  CONSTRAINT wallet_fee_parameters_version_ck CHECK (version >= 1),
  CONSTRAINT wallet_fee_parameters_updated_by_fk FOREIGN KEY (updated_by) REFERENCES app.users (user_id)
);
INSERT INTO app.wallet_fee_parameters (param_key, int_value, version, updated_by, updated_at) VALUES
  ('shipper_monthly_promo_vnd', 0, 1, NULL, now()),
  ('shop_monthly_promo_vnd', 0, 1, NULL, now()),
  ('shop_fee_per_order_vnd', 0, 1, NULL, now()),
  ('shop_topup_min_vnd', 100000, 1, NULL, now()),
  ('shipper_promo_refund_min_orders', 100, 1, NULL, now()),
  ('shipper_promo_refund_percent', 10, 1, NULL, now());

CREATE TABLE app.wallet_fee_parameter_changes (
  change_id uuid NOT NULL,
  param_key varchar(32) NOT NULL,
  old_value bigint NOT NULL,
  new_value bigint NOT NULL,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL,
  request_id uuid,

  CONSTRAINT wallet_fee_parameter_changes_pkey PRIMARY KEY (change_id),
  CONSTRAINT wallet_fee_parameter_changes_key_fk FOREIGN KEY (param_key) REFERENCES app.wallet_fee_parameters (param_key),
  CONSTRAINT wallet_fee_parameter_changes_by_fk FOREIGN KEY (changed_by) REFERENCES app.users (user_id),
  CONSTRAINT wallet_fee_parameter_changes_values_ck CHECK (old_value >= 0 AND new_value >= 0 AND old_value <> new_value)
);

-- Shared "never deleted / append-only" triggers for the tables below.
CREATE FUNCTION app.shop_wallet_reject_delete() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is never deleted (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE FUNCTION app.shop_wallet_reject_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;

-- ---------------------------------------------------------------------------------------------------
-- 2. The shop wallet
-- ---------------------------------------------------------------------------------------------------
-- arrears_vnd: debt of CLOSED months that the main wallet and the promotion could not pay. It is added to the next settlement; until the shop has
-- topped up enough, the application refuses new orders (the acceptance gate), but nothing is held or reserved.
CREATE TABLE app.shop_wallets (
  wallet_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  balance_vnd bigint NOT NULL DEFAULT 0,
  arrears_vnd bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,

  CONSTRAINT shop_wallets_pkey PRIMARY KEY (wallet_id),
  CONSTRAINT shop_wallets_shop_uq UNIQUE (shop_id),
  CONSTRAINT shop_wallets_wallet_shop_uq UNIQUE (wallet_id, shop_id),
  CONSTRAINT shop_wallets_shop_fk FOREIGN KEY (shop_id) REFERENCES app.shops (shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallets_balance_ck CHECK (balance_vnd >= 0 AND balance_vnd <= 9007199254740991),
  CONSTRAINT shop_wallets_arrears_ck CHECK (arrears_vnd >= 0 AND arrears_vnd <= 9007199254740991),
  CONSTRAINT shop_wallets_version_ck CHECK (version >= 1),
  CONSTRAINT shop_wallets_time_order_ck CHECK (updated_at >= created_at)
);

CREATE FUNCTION app.shop_wallets_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance_vnd <> 0 OR NEW.arrears_vnd <> 0 OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'SHOP_WALLET_MUST_START_AT_ZERO' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.wallet_id <> OLD.wallet_id OR NEW.shop_id <> OLD.shop_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'SHOP_WALLET_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'SHOP_WALLET_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallets_guard BEFORE INSERT OR UPDATE ON app.shop_wallets FOR EACH ROW EXECUTE FUNCTION app.shop_wallets_guard();
CREATE TRIGGER shop_wallets_no_delete BEFORE DELETE OR TRUNCATE ON app.shop_wallets FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();

-- Top-up requests (what a shop ASKS for; a request never moves money). PENDING -> CONFIRMED only, together with its topup.
-- transfer_code_key is the SAME shape as the Shipper's (NAP + 10 hex of the request id) so the existing SePay content rule and dashboard prefix keep
-- working; the settlement refuses a code found in both tables.
CREATE TABLE app.shop_wallet_topup_requests (
  request_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  amount_requested_vnd bigint NOT NULL,
  state varchar(12) NOT NULL DEFAULT 'PENDING',
  created_by_user_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  resolved_at timestamptz,
  transfer_code_key varchar(13) GENERATED ALWAYS AS ('NAP' || upper(substr(replace(request_id::text, '-', ''), 1, 10))) STORED,

  CONSTRAINT shop_wallet_topup_requests_pkey PRIMARY KEY (request_id),
  CONSTRAINT shop_wallet_topup_requests_owner_fk FOREIGN KEY (wallet_id, shop_id) REFERENCES app.shop_wallets (wallet_id, shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_topup_requests_created_by_fk FOREIGN KEY (created_by_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_topup_requests_wallet_uq UNIQUE (request_id, wallet_id),
  CONSTRAINT shop_wallet_topup_requests_code_uq UNIQUE (transfer_code_key),
  CONSTRAINT shop_wallet_topup_requests_amount_ck CHECK (amount_requested_vnd > 0 AND amount_requested_vnd <= 9007199254740991),
  CONSTRAINT shop_wallet_topup_requests_state_ck CHECK (state IN ('PENDING', 'CONFIRMED')),
  CONSTRAINT shop_wallet_topup_requests_resolved_ck CHECK ((state = 'PENDING') = (resolved_at IS NULL)),
  CONSTRAINT shop_wallet_topup_requests_version_ck CHECK (version >= 1),
  CONSTRAINT shop_wallet_topup_requests_time_order_ck CHECK (updated_at >= created_at)
);
CREATE INDEX shop_wallet_topup_requests_wallet_state_idx ON app.shop_wallet_topup_requests (wallet_id, state);

CREATE FUNCTION app.shop_wallet_topup_requests_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NEW.version <> 1 OR NEW.resolved_at IS NOT NULL THEN
      RAISE EXCEPTION 'SHOP_TOPUP_REQUEST_MUST_START_PENDING' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.request_id <> OLD.request_id OR NEW.wallet_id <> OLD.wallet_id OR NEW.shop_id <> OLD.shop_id
     OR NEW.amount_requested_vnd <> OLD.amount_requested_vnd OR NEW.created_by_user_id <> OLD.created_by_user_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'SHOP_TOPUP_REQUEST_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.state <> 'PENDING' OR NEW.state <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'SHOP_TOPUP_REQUEST_TRANSITION_REFUSED: % -> %', OLD.state, NEW.state USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'SHOP_TOPUP_REQUEST_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_topup_requests_guard BEFORE INSERT OR UPDATE ON app.shop_wallet_topup_requests FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_topup_requests_guard();
CREATE TRIGGER shop_wallet_topup_requests_no_delete BEFORE DELETE OR TRUNCATE ON app.shop_wallet_topup_requests FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();

-- Confirmed money received. The bank identity is unique: the same bank transaction can never be credited twice on a shop wallet (the application also
-- checks the Shipper registry app.wallet_bank_transactions before crediting, so one transfer is never credited to both).
CREATE TABLE app.shop_wallet_topups (
  topup_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  request_id uuid NOT NULL,
  bank_id varchar(16) NOT NULL,
  system_account_id uuid NOT NULL,
  canonical_transaction_id varchar(128) NOT NULL,
  actual_amount_vnd bigint NOT NULL,
  received_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_topups_pkey PRIMARY KEY (topup_id),
  CONSTRAINT shop_wallet_topups_wallet_fk FOREIGN KEY (wallet_id) REFERENCES app.shop_wallets (wallet_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_topups_request_fk FOREIGN KEY (request_id, wallet_id) REFERENCES app.shop_wallet_topup_requests (request_id, wallet_id) ON DELETE RESTRICT,
  -- No foreign key to app.system_owned_bank_accounts on purpose: the older top-up migration's down must stay able to drop that table. The credit locks the account FOR SHARE and checks can_receive.
  CONSTRAINT shop_wallet_topups_request_uq UNIQUE (request_id),
  CONSTRAINT shop_wallet_topups_identity_uq UNIQUE (bank_id, system_account_id, canonical_transaction_id),
  CONSTRAINT shop_wallet_topups_ledger_link_uq UNIQUE (topup_id, wallet_id, actual_amount_vnd),
  CONSTRAINT shop_wallet_topups_txid_ck CHECK (canonical_transaction_id ~ '^[^[:space:][:cntrl:]]([^[:cntrl:]]*[^[:space:][:cntrl:]])?$' AND length(canonical_transaction_id) <= 128),
  CONSTRAINT shop_wallet_topups_amount_ck CHECK (actual_amount_vnd > 0 AND actual_amount_vnd <= 9007199254740991)
);
CREATE TRIGGER shop_wallet_topups_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_topups FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

-- ONE owner per bank transaction, enforced atomically by the database for EVERY credit path: the Shipper registry (app.wallet_bank_transactions: SePay and the
-- Administrator's confirmation) and the shop topups. Each insert first claims the identity (bank, receiving account, transaction id) in this one table with
-- INSERT .. ON CONFLICT DO NOTHING; a concurrent claimant waits for the first transaction, then sees the claim and is refused when the owner kind differs. The same
-- owner repeating its own identity is left to that table's own unique rule (unchanged behaviour). Existing Shipper records are claimed by the backfill below.
CREATE TABLE app.wallet_bank_transaction_claims (
  bank_id varchar(16) NOT NULL,
  system_account_id uuid NOT NULL,
  canonical_transaction_id varchar(128) NOT NULL,
  owner_kind varchar(8) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT wallet_bank_transaction_claims_pkey PRIMARY KEY (bank_id, system_account_id, canonical_transaction_id),
  CONSTRAINT wallet_bank_transaction_claims_owner_ck CHECK (owner_kind IN ('DRIVER', 'SHOP'))
);
CREATE TRIGGER wallet_bank_transaction_claims_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.wallet_bank_transaction_claims FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();
-- Block concurrent Shipper inserts BEFORE the backfill snapshot and keep the lock until this transaction commits (after the claim trigger below is installed),
-- so no Shipper record can commit without a claim between the backfill and the trigger.
LOCK TABLE app.wallet_bank_transactions IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO app.wallet_bank_transaction_claims (bank_id, system_account_id, canonical_transaction_id, owner_kind)
  SELECT bank_id, system_owned_account_id, canonical_transaction_id, 'DRIVER' FROM app.wallet_bank_transactions;

CREATE FUNCTION app.wallet_bank_transaction_claim(p_bank varchar, p_account uuid, p_txid varchar, p_owner varchar) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  existing varchar;
BEGIN
  INSERT INTO app.wallet_bank_transaction_claims (bank_id, system_account_id, canonical_transaction_id, owner_kind)
    VALUES (p_bank, p_account, p_txid, p_owner) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT c.owner_kind INTO existing FROM app.wallet_bank_transaction_claims c
     WHERE c.bank_id = p_bank AND c.system_account_id = p_account AND c.canonical_transaction_id = p_txid;
    IF existing IS DISTINCT FROM p_owner THEN
      RAISE EXCEPTION 'BANK_TRANSACTION_ALREADY_CLAIMED: this bank transaction already belongs to another wallet owner' USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
END;
$$;
CREATE FUNCTION app.wallet_bank_transactions_claim() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.wallet_bank_transaction_claim(NEW.bank_id, NEW.system_owned_account_id, NEW.canonical_transaction_id, 'DRIVER');
  RETURN NEW;
END;
$$;
CREATE FUNCTION app.shop_wallet_topups_claim() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.wallet_bank_transaction_claim(NEW.bank_id, NEW.system_account_id, NEW.canonical_transaction_id, 'SHOP');
  RETURN NEW;
END;
$$;
CREATE TRIGGER wallet_bank_transactions_b_claim BEFORE INSERT ON app.wallet_bank_transactions FOR EACH ROW EXECUTE FUNCTION app.wallet_bank_transactions_claim();
CREATE TRIGGER shop_wallet_topups_claim BEFORE INSERT ON app.shop_wallet_topups FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_topups_claim();

-- Fees, settlements (the ledger kind MONTH_DEBIT points at a settlement), defined before the ledger that references them.
CREATE TABLE app.shop_fee_accruals (
  accrual_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  order_id uuid NOT NULL,
  month_key date NOT NULL,
  amount_vnd bigint NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT shop_fee_accruals_pkey PRIMARY KEY (accrual_id),
  CONSTRAINT shop_fee_accruals_wallet_fk FOREIGN KEY (wallet_id, shop_id) REFERENCES app.shop_wallets (wallet_id, shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_fee_accruals_order_fk FOREIGN KEY (order_id) REFERENCES app.orders (order_id) ON DELETE RESTRICT,
  -- One fee per order, ever: a repeat of the completion cannot charge twice.
  CONSTRAINT shop_fee_accruals_order_uq UNIQUE (order_id),
  CONSTRAINT shop_fee_accruals_month_ck CHECK (extract(day FROM month_key) = 1),
  CONSTRAINT shop_fee_accruals_amount_ck CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991)
);
CREATE INDEX shop_fee_accruals_wallet_month_idx ON app.shop_fee_accruals (wallet_id, month_key);
CREATE TRIGGER shop_fee_accruals_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_fee_accruals FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

-- owed = this month's accruals + arrears brought in. It is paid in this order: main wallet, then the promotion (at most the month's bucket), then what is
-- left becomes the new arrears. One row per wallet and month: the settlement is idempotent by this key.
CREATE TABLE app.shop_wallet_settlements (
  settlement_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  month_key date NOT NULL,
  accrued_vnd bigint NOT NULL,
  arrears_in_vnd bigint NOT NULL,
  from_main_vnd bigint NOT NULL,
  from_promo_vnd bigint NOT NULL,
  arrears_out_vnd bigint NOT NULL,
  settled_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_settlements_pkey PRIMARY KEY (settlement_id),
  CONSTRAINT shop_wallet_settlements_wallet_fk FOREIGN KEY (wallet_id, shop_id) REFERENCES app.shop_wallets (wallet_id, shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_settlements_month_uq UNIQUE (wallet_id, month_key),
  CONSTRAINT shop_wallet_settlements_wallet_uq UNIQUE (settlement_id, wallet_id),
  CONSTRAINT shop_wallet_settlements_month_ck CHECK (extract(day FROM month_key) = 1),
  CONSTRAINT shop_wallet_settlements_amounts_ck CHECK (accrued_vnd >= 0 AND arrears_in_vnd >= 0 AND from_main_vnd >= 0 AND from_promo_vnd >= 0 AND arrears_out_vnd >= 0
    AND accrued_vnd + arrears_in_vnd = from_main_vnd + from_promo_vnd + arrears_out_vnd)
);
CREATE TRIGGER shop_wallet_settlements_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_settlements FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

-- The ledger (append-only, chained).
CREATE TABLE app.shop_wallet_ledger_entries (
  entry_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  sequence_no bigint NOT NULL,
  entry_kind varchar(16) NOT NULL,
  delta_vnd bigint NOT NULL,
  balance_after_vnd bigint NOT NULL,
  created_at timestamptz NOT NULL,
  topup_id uuid,
  settlement_id uuid,

  CONSTRAINT shop_wallet_ledger_entries_pkey PRIMARY KEY (entry_id),
  CONSTRAINT shop_wallet_ledger_entries_wallet_fk FOREIGN KEY (wallet_id) REFERENCES app.shop_wallets (wallet_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_ledger_entries_sequence_uq UNIQUE (wallet_id, sequence_no),
  CONSTRAINT shop_wallet_ledger_entries_sequence_ck CHECK (sequence_no >= 1),
  CONSTRAINT shop_wallet_ledger_entries_kind_ck CHECK (entry_kind IN ('TOPUP', 'MONTH_DEBIT')),
  CONSTRAINT shop_wallet_ledger_entries_delta_ck CHECK (
    delta_vnd BETWEEN -9007199254740991 AND 9007199254740991
    AND ((entry_kind = 'TOPUP' AND delta_vnd > 0) OR (entry_kind = 'MONTH_DEBIT' AND delta_vnd < 0))
  ),
  CONSTRAINT shop_wallet_ledger_entries_balance_after_ck CHECK (balance_after_vnd >= 0 AND balance_after_vnd <= 9007199254740991),
  CONSTRAINT shop_wallet_ledger_entries_source_ck CHECK (
    (entry_kind = 'TOPUP' AND topup_id IS NOT NULL AND settlement_id IS NULL) OR (entry_kind = 'MONTH_DEBIT' AND settlement_id IS NOT NULL AND topup_id IS NULL)
  ),
  CONSTRAINT shop_wallet_ledger_entries_topup_uq UNIQUE (topup_id),
  CONSTRAINT shop_wallet_ledger_entries_settlement_uq UNIQUE (settlement_id),
  -- Same topup, same wallet, the amount of the topup: a credit of any other size or on another wallet cannot commit. A MONTH_DEBIT is proved against its
  -- settlement by shop_wallet_assert_invariants (its delta is negative, the settlement stores the positive amount).
  CONSTRAINT shop_wallet_ledger_entries_topup_fk FOREIGN KEY (topup_id, wallet_id, delta_vnd) REFERENCES app.shop_wallet_topups (topup_id, wallet_id, actual_amount_vnd)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE TRIGGER shop_wallet_ledger_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_ledger_entries FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

CREATE FUNCTION app.shop_wallet_ledger_chain() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  last_sequence bigint;
  last_balance bigint;
BEGIN
  PERFORM 1 FROM app.shop_wallets WHERE wallet_id = NEW.wallet_id FOR UPDATE;
  SELECT l.sequence_no, l.balance_after_vnd INTO last_sequence, last_balance
    FROM app.shop_wallet_ledger_entries l WHERE l.wallet_id = NEW.wallet_id ORDER BY l.sequence_no DESC LIMIT 1;
  IF NOT FOUND THEN
    last_sequence := 0;
    last_balance := 0;
  END IF;
  IF NEW.sequence_no <> last_sequence + 1 OR NEW.balance_after_vnd <> last_balance + NEW.delta_vnd THEN
    RAISE EXCEPTION 'SHOP_WALLET_LEDGER_CHAIN_BROKEN' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_ledger_chain BEFORE INSERT ON app.shop_wallet_ledger_entries FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_ledger_chain();

-- The commit-time invariant for a shop wallet: balance = SUM(ledger) = last balance_after; every topup has exactly one TOPUP credit of its amount (and a
-- CONFIRMED request); every MONTH_DEBIT equals the main-wallet part of its settlement.
CREATE FUNCTION app.shop_wallet_assert_invariants(target_wallet uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  wallet_balance bigint;
  ledger_sum numeric;
  last_balance bigint;
  bad integer;
BEGIN
  SELECT w.balance_vnd INTO wallet_balance FROM app.shop_wallets w WHERE w.wallet_id = target_wallet;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT COALESCE(SUM(l.delta_vnd), 0) INTO ledger_sum FROM app.shop_wallet_ledger_entries l WHERE l.wallet_id = target_wallet;
  SELECT l.balance_after_vnd INTO last_balance FROM app.shop_wallet_ledger_entries l WHERE l.wallet_id = target_wallet ORDER BY l.sequence_no DESC LIMIT 1;
  IF NOT FOUND THEN
    last_balance := 0;
  END IF;
  IF wallet_balance::numeric <> ledger_sum OR wallet_balance <> last_balance THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: balance does not equal the ledger' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*) INTO bad FROM app.shop_wallet_topups t
   WHERE t.wallet_id = target_wallet
     AND (SELECT count(*) FROM app.shop_wallet_ledger_entries l WHERE l.topup_id = t.topup_id AND l.entry_kind = 'TOPUP' AND l.delta_vnd = t.actual_amount_vnd) <> 1;
  IF bad > 0 THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: a topup needs exactly one ledger credit of its amount' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*) INTO bad FROM app.shop_wallet_ledger_entries l
   WHERE l.wallet_id = target_wallet AND l.entry_kind = 'MONTH_DEBIT'
     AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_settlements s WHERE s.settlement_id = l.settlement_id AND s.wallet_id = l.wallet_id AND s.from_main_vnd = -l.delta_vnd);
  IF bad > 0 THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: a month debit must equal the main-wallet part of its settlement' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*) INTO bad FROM app.shop_wallet_settlements s
   WHERE s.wallet_id = target_wallet AND s.from_main_vnd > 0
     AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_ledger_entries l WHERE l.settlement_id = s.settlement_id AND l.entry_kind = 'MONTH_DEBIT');
  IF bad > 0 THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: a settlement that took money needs its month debit' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;
CREATE FUNCTION app.shop_wallet_invariants_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.shop_wallet_assert_invariants(NEW.wallet_id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shop_wallets_invariants AFTER INSERT OR UPDATE ON app.shop_wallets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_invariants_trigger();
CREATE CONSTRAINT TRIGGER shop_wallet_ledger_invariants AFTER INSERT ON app.shop_wallet_ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_invariants_trigger();
CREATE CONSTRAINT TRIGGER shop_wallet_topups_invariants AFTER INSERT ON app.shop_wallet_topups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_invariants_trigger();
CREATE CONSTRAINT TRIGGER shop_wallet_settlements_invariants AFTER INSERT ON app.shop_wallet_settlements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_invariants_trigger();

-- A topup request is CONFIRMED if and only if it has its topup.
CREATE FUNCTION app.shop_wallet_topup_request_assert() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  target uuid := NEW.request_id;
  request_state varchar;
BEGIN
  SELECT r.state INTO request_state FROM app.shop_wallet_topup_requests r WHERE r.request_id = target;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF (request_state = 'CONFIRMED') <> EXISTS (SELECT 1 FROM app.shop_wallet_topups t WHERE t.request_id = target) THEN
    RAISE EXCEPTION 'SHOP_WALLET_INVARIANT_VIOLATION: a request is CONFIRMED if and only if it has its topup' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shop_wallet_requests_confirmed AFTER INSERT OR UPDATE ON app.shop_wallet_topup_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_topup_request_assert();
CREATE CONSTRAINT TRIGGER shop_wallet_topups_request_confirmed AFTER INSERT ON app.shop_wallet_topups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_topup_request_assert();

-- ---------------------------------------------------------------------------------------------------
-- 6. Promotion buckets (Shipper and shop): one per owner and month; used only to pay a commission or a fee
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE app.shipper_promo_buckets (
  driver_id uuid NOT NULL,
  month_key date NOT NULL,
  granted_vnd bigint NOT NULL,
  used_vnd bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,

  CONSTRAINT shipper_promo_buckets_pkey PRIMARY KEY (driver_id, month_key),
  CONSTRAINT shipper_promo_buckets_driver_fk FOREIGN KEY (driver_id) REFERENCES app.drivers (driver_id) ON DELETE RESTRICT,
  CONSTRAINT shipper_promo_buckets_month_ck CHECK (extract(day FROM month_key) = 1),
  CONSTRAINT shipper_promo_buckets_amount_ck CHECK (granted_vnd >= 0 AND granted_vnd <= 9007199254740991 AND used_vnd >= 0 AND used_vnd <= granted_vnd),
  CONSTRAINT shipper_promo_buckets_version_ck CHECK (version >= 1)
);
CREATE TABLE app.shop_promo_buckets (
  shop_id uuid NOT NULL,
  month_key date NOT NULL,
  granted_vnd bigint NOT NULL,
  used_vnd bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,

  CONSTRAINT shop_promo_buckets_pkey PRIMARY KEY (shop_id, month_key),
  CONSTRAINT shop_promo_buckets_shop_fk FOREIGN KEY (shop_id) REFERENCES app.shops (shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_promo_buckets_month_ck CHECK (extract(day FROM month_key) = 1),
  CONSTRAINT shop_promo_buckets_amount_ck CHECK (granted_vnd >= 0 AND granted_vnd <= 9007199254740991 AND used_vnd >= 0 AND used_vnd <= granted_vnd),
  CONSTRAINT shop_promo_buckets_version_ck CHECK (version >= 1)
);

-- A bucket is created with its grant and nothing used; afterwards only used_vnd may rise (never fall, never exceed granted), the version moves by one,
-- and nothing is deleted: expired promotion simply stops being usable (the month key is in the past), it is never carried over or topped up.
CREATE FUNCTION app.promo_bucket_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.used_vnd <> 0 OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'PROMO_BUCKET_MUST_START_UNUSED' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.granted_vnd <> OLD.granted_vnd OR NEW.month_key <> OLD.month_key OR NEW.created_at <> OLD.created_at
     OR to_jsonb(NEW) - 'granted_vnd' - 'used_vnd' - 'version' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'granted_vnd' - 'used_vnd' - 'version' - 'updated_at' THEN
    RAISE EXCEPTION 'PROMO_BUCKET_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.used_vnd < OLD.used_vnd OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'PROMO_BUCKET_ONLY_GROWS_BY_USE' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shipper_promo_buckets_guard BEFORE INSERT OR UPDATE ON app.shipper_promo_buckets FOR EACH ROW EXECUTE FUNCTION app.promo_bucket_guard();
CREATE TRIGGER shop_promo_buckets_guard BEFORE INSERT OR UPDATE ON app.shop_promo_buckets FOR EACH ROW EXECUTE FUNCTION app.promo_bucket_guard();
CREATE TRIGGER shipper_promo_buckets_no_delete BEFORE DELETE OR TRUNCATE ON app.shipper_promo_buckets FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();
CREATE TRIGGER shop_promo_buckets_no_delete BEFORE DELETE OR TRUNCATE ON app.shop_promo_buckets FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();

-- What the Shipper's promotion paid, per assignment (append-only). The commission of an assignment is covered first by this amount and only the rest
-- is taken from the held money: the ledger debit is hold - promo (no ledger row when promo covers all).
CREATE TABLE app.driver_promo_usages (
  assignment_id uuid NOT NULL,
  driver_id uuid NOT NULL,
  month_key date NOT NULL,
  amount_vnd bigint NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT driver_promo_usages_pkey PRIMARY KEY (assignment_id),
  CONSTRAINT driver_promo_usages_assignment_fk FOREIGN KEY (assignment_id) REFERENCES app.delivery_assignments (assignment_id) ON DELETE RESTRICT,
  CONSTRAINT driver_promo_usages_bucket_fk FOREIGN KEY (driver_id, month_key) REFERENCES app.shipper_promo_buckets (driver_id, month_key) ON DELETE RESTRICT,
  CONSTRAINT driver_promo_usages_amount_ck CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991)
);
CREATE TRIGGER driver_promo_usages_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.driver_promo_usages FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

-- The Shipper's monthly refund of promotion (Owner decision 2026-12-06, section D). Evaluated ONCE per Shipper and month, at the first money touch of that month,
-- from the month before it: when the Shipper completed at least min_orders deliveries then (every kind, Gọi ship included), the refund is percent% of the
-- commission paid from the MAIN wallet then (a part paid by promotion is not counted). The amount is added to the new month's promotion bucket. Append-only:
-- this row is the idempotency key of the grant; the rule of the formula is checked here, not only in the application.
CREATE TABLE app.shipper_promo_refunds (
  driver_id uuid NOT NULL,
  month_key date NOT NULL,
  source_month_key date NOT NULL,
  completed_orders bigint NOT NULL,
  commission_from_wallet_vnd bigint NOT NULL,
  min_orders bigint NOT NULL,
  percent_applied bigint NOT NULL,
  eligible boolean NOT NULL,
  refund_vnd bigint NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT shipper_promo_refunds_pkey PRIMARY KEY (driver_id, month_key),
  CONSTRAINT shipper_promo_refunds_driver_fk FOREIGN KEY (driver_id) REFERENCES app.drivers (driver_id) ON DELETE RESTRICT,
  CONSTRAINT shipper_promo_refunds_months_ck CHECK (extract(day FROM month_key) = 1 AND extract(day FROM source_month_key) = 1 AND source_month_key < month_key),
  CONSTRAINT shipper_promo_refunds_amount_ck CHECK (
    completed_orders >= 0 AND commission_from_wallet_vnd >= 0 AND min_orders >= 1 AND percent_applied BETWEEN 0 AND 100
    AND commission_from_wallet_vnd <= 9007199254740991 AND refund_vnd >= 0
  ),
  CONSTRAINT shipper_promo_refunds_formula_ck CHECK (
    eligible = (completed_orders >= min_orders)
    AND refund_vnd = CASE WHEN eligible THEN (commission_from_wallet_vnd * percent_applied) / 100 ELSE 0 END
  )
);
CREATE TRIGGER shipper_promo_refunds_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shipper_promo_refunds FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

-- Commit-time: a bucket's used_vnd equals what was spent from it (Shipper: the usages; shop: the settlements' promo part).
CREATE FUNCTION app.shipper_promo_bucket_assert() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  spent numeric;
  b_driver uuid := NEW.driver_id;
  b_month date := NEW.month_key;
BEGIN
  SELECT COALESCE(SUM(u.amount_vnd), 0) INTO spent FROM app.driver_promo_usages u WHERE u.driver_id = b_driver AND u.month_key = b_month;
  IF spent <> (SELECT b.used_vnd FROM app.shipper_promo_buckets b WHERE b.driver_id = b_driver AND b.month_key = b_month) THEN
    RAISE EXCEPTION 'PROMO_BUCKET_INVARIANT_VIOLATION: the Shipper bucket does not equal its usages' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER driver_promo_usages_bucket_check AFTER INSERT ON app.driver_promo_usages
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shipper_promo_bucket_assert();
CREATE CONSTRAINT TRIGGER shipper_promo_buckets_check AFTER INSERT OR UPDATE ON app.shipper_promo_buckets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shipper_promo_bucket_assert();

CREATE FUNCTION app.shop_promo_bucket_assert() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  spent numeric;
  b_shop uuid := NEW.shop_id;
  b_month date := NEW.month_key;
BEGIN
  SELECT COALESCE(SUM(s.from_promo_vnd), 0) INTO spent FROM app.shop_wallet_settlements s WHERE s.shop_id = b_shop AND s.month_key = b_month;
  IF spent <> COALESCE((SELECT b.used_vnd FROM app.shop_promo_buckets b WHERE b.shop_id = b_shop AND b.month_key = b_month), 0) THEN
    RAISE EXCEPTION 'PROMO_BUCKET_INVARIANT_VIOLATION: the shop bucket does not equal its settlements' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shop_promo_buckets_check AFTER INSERT OR UPDATE ON app.shop_promo_buckets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_promo_bucket_assert();
CREATE CONSTRAINT TRIGGER shop_wallet_settlements_bucket_check AFTER INSERT ON app.shop_wallet_settlements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_promo_bucket_assert();

-- The Shipper ledger gate and the capture assertion, replaced (same names and signatures) so that the commission of an assignment may be covered by its
-- promotion usage: the COMMISSION_DEBIT is then exactly hold - promo, and none exists when promo covers the whole hold. Every other branch of the gate
-- is the text of the withdrawals migration, unchanged. With no usage row (promo 0) both functions behave exactly as before.
CREATE OR REPLACE FUNCTION app.wallet_ledger_source_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_kind = 'TOPUP' AND NEW.topup_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM app.wallet_topups t
        WHERE t.topup_id = NEW.topup_id AND t.wallet_id = NEW.wallet_id AND t.actual_amount_vnd = NEW.delta_vnd
     ) THEN
    RETURN NEW;
  END IF;
  IF NEW.entry_kind = 'COMMISSION_DEBIT' AND NEW.commission_assignment_id IS NOT NULL AND EXISTS (
       SELECT 1
         FROM app.wallet_holds h
        WHERE h.commission_assignment_id = NEW.commission_assignment_id
          AND h.wallet_id = NEW.wallet_id
          AND h.purpose = 'COMMISSION'
          AND h.status = 'CAPTURED'
          AND h.amount_vnd = -NEW.delta_vnd + COALESCE((SELECT u.amount_vnd FROM app.driver_promo_usages u WHERE u.assignment_id = NEW.commission_assignment_id), 0)) THEN
    RETURN NEW;
  END IF;
  IF NEW.entry_kind = 'WITHDRAWAL_DEBIT' AND NEW.withdrawal_id IS NOT NULL AND EXISTS (
       SELECT 1
         FROM app.wallet_holds h
         JOIN app.wallet_withdrawals d ON d.withdrawal_id = h.withdrawal_id AND d.hold_id = h.hold_id
        WHERE h.withdrawal_id = NEW.withdrawal_id
          AND h.wallet_id = NEW.wallet_id
          AND d.wallet_id = NEW.wallet_id
          AND h.purpose = 'WITHDRAWAL'
          AND h.status = 'CAPTURED'
          AND h.amount_vnd = -NEW.delta_vnd
          AND d.amount_vnd = h.amount_vnd) THEN
    RETURN NEW;
  END IF;
  IF NEW.entry_kind IN ('ADJUSTMENT_CREDIT', 'ADJUSTMENT_DEBIT') AND NEW.adjustment_id IS NOT NULL AND EXISTS (
       SELECT 1
         FROM app.wallet_adjustments a
        WHERE a.adjustment_id = NEW.adjustment_id
          AND a.wallet_id = NEW.wallet_id
          AND a.amount_vnd = abs(NEW.delta_vnd)
          AND ((a.direction = 'REFUND_TO_SHIPPER' AND NEW.entry_kind = 'ADJUSTMENT_CREDIT')
            OR (a.direction = 'CHARGE_TO_SHIPPER' AND NEW.entry_kind = 'ADJUSTMENT_DEBIT'))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'WALLET_LEDGER_SOURCE_NOT_AVAILABLE: a ledger row needs a valid business source and none exists for it'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE OR REPLACE FUNCTION app.wallet_commission_capture_assert(target_assignment uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  hold_status varchar;
  hold_amount bigint;
  debit_count integer;
  debit_sum bigint;
  promo bigint;
  expected bigint;
BEGIN
  SELECT h.status, h.amount_vnd INTO hold_status, hold_amount FROM app.wallet_holds h WHERE h.commission_assignment_id = target_assignment;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), COALESCE(SUM(-l.delta_vnd), 0) INTO debit_count, debit_sum FROM app.wallet_ledger_entries l WHERE l.commission_assignment_id = target_assignment;
  SELECT COALESCE(SUM(u.amount_vnd), 0) INTO promo FROM app.driver_promo_usages u WHERE u.assignment_id = target_assignment;
  expected := hold_amount - promo;
  IF hold_status = 'CAPTURED' THEN
    IF promo > hold_amount OR (expected > 0 AND (debit_count <> 1 OR debit_sum <> expected)) OR (expected = 0 AND debit_count <> 0) THEN
      RAISE EXCEPTION 'WALLET_INVARIANT_VIOLATION: a commission hold and its debit disagree' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF debit_count <> 0 OR promo <> 0 THEN
    RAISE EXCEPTION 'WALLET_INVARIANT_VIOLATION: a commission hold and its debit disagree' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;
CREATE FUNCTION app.driver_promo_usage_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.wallet_commission_capture_assert(NEW.assignment_id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER driver_promo_usages_capture AFTER INSERT ON app.driver_promo_usages
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.driver_promo_usage_trigger();

-- Down Migration
-- Only for disposable test or experimental databases. Refused (data untouched) when any shop wallet, fee, promotion or usage row exists: money history is never dropped.
LOCK TABLE app.shop_wallets, app.shop_wallet_ledger_entries, app.shop_fee_accruals, app.shop_wallet_settlements, app.shop_wallet_topups, app.shop_wallet_topup_requests,
  app.shipper_promo_buckets, app.shop_promo_buckets, app.driver_promo_usages, app.shipper_promo_refunds IN ACCESS EXCLUSIVE MODE;
DO $latch$
DECLARE
  rows_found bigint;
BEGIN
  SELECT (SELECT count(*) FROM app.shop_wallets) + (SELECT count(*) FROM app.shop_wallet_ledger_entries) + (SELECT count(*) FROM app.shop_fee_accruals)
       + (SELECT count(*) FROM app.shop_wallet_settlements) + (SELECT count(*) FROM app.shop_wallet_topups) + (SELECT count(*) FROM app.shop_wallet_topup_requests)
       + (SELECT count(*) FROM app.shipper_promo_buckets) + (SELECT count(*) FROM app.shop_promo_buckets) + (SELECT count(*) FROM app.driver_promo_usages)
       + (SELECT count(*) FROM app.shipper_promo_refunds)
    INTO rows_found;
  IF rows_found > 0 THEN
    RAISE EXCEPTION 'SHOP_WALLET_DOWN_REFUSED: % shop wallet or promotion row(s) exist; money history is never dropped', rows_found USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$latch$;
DROP TRIGGER wallet_bank_transactions_b_claim ON app.wallet_bank_transactions;
DROP TRIGGER shop_wallet_topups_claim ON app.shop_wallet_topups;
DROP FUNCTION app.wallet_bank_transactions_claim();
DROP FUNCTION app.shop_wallet_topups_claim();
DROP FUNCTION app.wallet_bank_transaction_claim(varchar, uuid, varchar, varchar);
DROP TABLE app.wallet_bank_transaction_claims;
DROP TRIGGER driver_promo_usages_capture ON app.driver_promo_usages;
DROP FUNCTION app.driver_promo_usage_trigger();
CREATE OR REPLACE FUNCTION app.wallet_commission_capture_assert(target_assignment uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  hold_status varchar;
  hold_amount bigint;
  debit_count integer;
  debit_sum bigint;
BEGIN
  SELECT h.status, h.amount_vnd INTO hold_status, hold_amount FROM app.wallet_holds h WHERE h.commission_assignment_id = target_assignment;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), COALESCE(SUM(-l.delta_vnd), 0) INTO debit_count, debit_sum FROM app.wallet_ledger_entries l WHERE l.commission_assignment_id = target_assignment;
  IF (hold_status = 'CAPTURED' AND (debit_count <> 1 OR debit_sum <> hold_amount)) OR (hold_status <> 'CAPTURED' AND debit_count <> 0) THEN
    RAISE EXCEPTION 'WALLET_INVARIANT_VIOLATION: a commission hold and its debit disagree' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION app.wallet_ledger_source_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_kind = 'TOPUP' AND NEW.topup_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM app.wallet_topups t
        WHERE t.topup_id = NEW.topup_id AND t.wallet_id = NEW.wallet_id AND t.actual_amount_vnd = NEW.delta_vnd
     ) THEN
    RETURN NEW;
  END IF;
  IF NEW.entry_kind = 'COMMISSION_DEBIT' AND NEW.commission_assignment_id IS NOT NULL AND EXISTS (
       SELECT 1
         FROM app.wallet_holds h
        WHERE h.commission_assignment_id = NEW.commission_assignment_id
          AND h.wallet_id = NEW.wallet_id
          AND h.purpose = 'COMMISSION'
          AND h.status = 'CAPTURED'
          AND h.amount_vnd = -NEW.delta_vnd) THEN
    RETURN NEW;
  END IF;
  IF NEW.entry_kind = 'WITHDRAWAL_DEBIT' AND NEW.withdrawal_id IS NOT NULL AND EXISTS (
       SELECT 1
         FROM app.wallet_holds h
         JOIN app.wallet_withdrawals d ON d.withdrawal_id = h.withdrawal_id AND d.hold_id = h.hold_id
        WHERE h.withdrawal_id = NEW.withdrawal_id
          AND h.wallet_id = NEW.wallet_id
          AND d.wallet_id = NEW.wallet_id
          AND h.purpose = 'WITHDRAWAL'
          AND h.status = 'CAPTURED'
          AND h.amount_vnd = -NEW.delta_vnd
          AND d.amount_vnd = h.amount_vnd) THEN
    RETURN NEW;
  END IF;
  IF NEW.entry_kind IN ('ADJUSTMENT_CREDIT', 'ADJUSTMENT_DEBIT') AND NEW.adjustment_id IS NOT NULL AND EXISTS (
       SELECT 1
         FROM app.wallet_adjustments a
        WHERE a.adjustment_id = NEW.adjustment_id
          AND a.wallet_id = NEW.wallet_id
          AND a.amount_vnd = abs(NEW.delta_vnd)
          AND ((a.direction = 'REFUND_TO_SHIPPER' AND NEW.entry_kind = 'ADJUSTMENT_CREDIT')
            OR (a.direction = 'CHARGE_TO_SHIPPER' AND NEW.entry_kind = 'ADJUSTMENT_DEBIT'))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'WALLET_LEDGER_SOURCE_NOT_AVAILABLE: a ledger row needs a valid business source and none exists for it'
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER shop_wallet_settlements_bucket_check ON app.shop_wallet_settlements;
DROP TRIGGER shop_promo_buckets_check ON app.shop_promo_buckets;
DROP FUNCTION app.shop_promo_bucket_assert();
DROP TRIGGER shipper_promo_buckets_check ON app.shipper_promo_buckets;
DROP TRIGGER driver_promo_usages_bucket_check ON app.driver_promo_usages;
DROP FUNCTION app.shipper_promo_bucket_assert();
DROP TABLE app.driver_promo_usages;
DROP TABLE app.shipper_promo_refunds;
DROP TABLE app.shop_promo_buckets;
DROP TABLE app.shipper_promo_buckets;
DROP FUNCTION app.promo_bucket_guard();
DROP TRIGGER shop_wallet_topups_request_confirmed ON app.shop_wallet_topups;
DROP TRIGGER shop_wallet_requests_confirmed ON app.shop_wallet_topup_requests;
DROP FUNCTION app.shop_wallet_topup_request_assert();
DROP TRIGGER shop_wallet_settlements_invariants ON app.shop_wallet_settlements;
DROP TRIGGER shop_wallet_topups_invariants ON app.shop_wallet_topups;
DROP TRIGGER shop_wallet_ledger_invariants ON app.shop_wallet_ledger_entries;
DROP TRIGGER shop_wallets_invariants ON app.shop_wallets;
DROP FUNCTION app.shop_wallet_invariants_trigger();
DROP FUNCTION app.shop_wallet_assert_invariants(uuid);
DROP TABLE app.shop_wallet_ledger_entries;
DROP FUNCTION app.shop_wallet_ledger_chain();
DROP TABLE app.shop_wallet_settlements;
DROP TABLE app.shop_fee_accruals;
DROP TABLE app.shop_wallet_topups;
DROP TABLE app.shop_wallet_topup_requests;
DROP FUNCTION app.shop_wallet_topup_requests_guard();
DROP TABLE app.shop_wallets;
DROP FUNCTION app.shop_wallets_guard();
DROP FUNCTION app.shop_wallet_reject_mutation();
DROP FUNCTION app.shop_wallet_reject_delete();
DROP TABLE app.wallet_fee_parameter_changes;
DROP TABLE app.wallet_fee_parameters;
