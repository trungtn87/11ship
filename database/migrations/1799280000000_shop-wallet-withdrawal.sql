-- Up Migration
-- Shop wallet withdrawal (Owner decision 2026-12-07): the shop asks for money from its MAIN wallet to be paid out by hand (an Administrator transfers it at the
-- bank and records "paid"), like the Shipper's withdrawal. Promotion money (app.shop_promo_buckets) is never withdrawable. Backend only.
--
-- WHY A SEPARATE SET OF TABLES (same reason as app.shop_wallets): app.wallet_withdrawals / wallet_holds / wallet_bank_transactions are hard-wired to
-- app.driver_wallets and the Shipper, with ledger-gate functions and FKs that name them. Generalising them would rewrite constraints on live money tables.
--
-- WHY "DEBIT AT CREATION" AND NOT A HELD AMOUNT: the shop ledger has no hold and the monthly settlement (lazy, in other transactions) takes whatever the main
-- wallet balance is. A WITHDRAW_DEBIT ledger entry at creation (and a WITHDRAW_REFUND on cancel / "certainly not sent") makes balance = SUM(ledger) and
-- balance >= 0 keep holding with no new column, and the settlement can never reach money that is already promised to a payout.
--
-- Additive: new tables, one new parameter, the shop ledger's kind/delta/source CHECKs REPLACED by wider ones (same rules plus the two new kinds), the bank
-- transaction claims owner CHECK widened by 'SHOP_OUT'. Earlier migrations are not edited. Amounts are bigint VND, bounded by 9007199254740991.

-- ---------------------------------------------------------------------------------------------------
-- 1. The minimum withdrawal (Owner 2026-12-07: a parameter, default 50.000)
-- ---------------------------------------------------------------------------------------------------
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_key_ck;
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN
  ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent', 'shop_withdrawal_min_vnd'));
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_withdrawal_min_ck CHECK (param_key <> 'shop_withdrawal_min_vnd' OR int_value >= 1);
INSERT INTO app.wallet_fee_parameters (param_key, int_value, version, updated_by, updated_at) VALUES ('shop_withdrawal_min_vnd', 50000, 1, NULL, now());

-- ---------------------------------------------------------------------------------------------------
-- 2. The shop's bank account (one current account per shop; same shape as app.driver_bank_accounts)
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE app.shop_bank_accounts (
  shop_id uuid NOT NULL,
  bank_code varchar(16) NOT NULL,
  bank_name varchar(120) NOT NULL,
  account_number varchar(20) NOT NULL,
  account_holder varchar(120) NOT NULL,
  verification_state varchar(16) NOT NULL DEFAULT 'UNVERIFIED',
  verified_by uuid,
  verified_at timestamptz,
  rejection_reason varchar(500),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,

  CONSTRAINT shop_bank_accounts_pkey PRIMARY KEY (shop_id),
  CONSTRAINT shop_bank_accounts_shop_fk FOREIGN KEY (shop_id) REFERENCES app.shops (shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_bank_accounts_verified_by_fk FOREIGN KEY (verified_by) REFERENCES app.users (user_id),
  CONSTRAINT shop_bank_accounts_bank_code_ck CHECK (bank_code ~ '^[A-Z0-9]{2,16}$'),
  CONSTRAINT shop_bank_accounts_number_ck CHECK (account_number ~ '^[0-9]{6,20}$'),
  CONSTRAINT shop_bank_accounts_holder_ck CHECK (length(btrim(account_holder)) >= 1),
  CONSTRAINT shop_bank_accounts_state_ck CHECK (verification_state IN ('UNVERIFIED', 'VERIFIED', 'REJECTED')),
  CONSTRAINT shop_bank_accounts_verified_ck CHECK (
    (verification_state = 'VERIFIED' AND verified_by IS NOT NULL AND verified_at IS NOT NULL AND rejection_reason IS NULL)
    OR (verification_state = 'REJECTED' AND rejection_reason IS NOT NULL AND length(btrim(rejection_reason)) >= 1 AND verified_by IS NULL AND verified_at IS NULL)
    OR (verification_state = 'UNVERIFIED' AND rejection_reason IS NULL AND verified_by IS NULL AND verified_at IS NULL)
  ),
  CONSTRAINT shop_bank_accounts_time_order_ck CHECK (updated_at >= created_at)
);
CREATE TRIGGER shop_wallet_bank_accounts_no_delete BEFORE DELETE OR TRUNCATE ON app.shop_bank_accounts FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();

-- ---------------------------------------------------------------------------------------------------
-- 3. The withdrawal request (states as the Shipper's: PENDING -> PROCESSING -> PAID | RECONCILIATION, PENDING -> CANCELLED, RECONCILIATION -> PAID | CANCELLED)
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE app.shop_wallet_withdrawals (
  withdrawal_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  amount_vnd bigint NOT NULL,
  state varchar(14) NOT NULL DEFAULT 'PENDING',
  version bigint NOT NULL DEFAULT 1,
  -- The destination exactly as the shop's VERIFIED account was at creation. Immutable: a later bank change never rewrites it.
  bank_code varchar(16) NOT NULL,
  bank_name varchar(120) NOT NULL,
  account_number varchar(20) NOT NULL,
  account_holder varchar(120) NOT NULL,
  bank_snapshot_at timestamptz NOT NULL,
  bank_verified_at timestamptz NOT NULL,
  created_by_user_id uuid NOT NULL,
  processing_owner_user_id uuid,
  processing_attempt_id uuid,
  processing_started_at timestamptz,
  reconciliation_reason varchar(24),
  reconciliation_reported_by_user_id uuid,
  reconciliation_reported_at timestamptz,
  bank_record_id uuid,
  outcome varchar(24),
  resolved_by_user_id uuid,
  resolved_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_withdrawals_pkey PRIMARY KEY (withdrawal_id),
  CONSTRAINT shop_wallet_withdrawals_owner_fk FOREIGN KEY (wallet_id, shop_id) REFERENCES app.shop_wallets (wallet_id, shop_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawals_created_by_fk FOREIGN KEY (created_by_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawals_owner_user_fk FOREIGN KEY (processing_owner_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawals_reported_by_fk FOREIGN KEY (reconciliation_reported_by_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawals_resolved_by_fk FOREIGN KEY (resolved_by_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawals_bank_record_uq UNIQUE (bank_record_id),
  CONSTRAINT shop_wallet_withdrawals_wallet_uq UNIQUE (withdrawal_id, wallet_id),
  CONSTRAINT shop_wallet_withdrawals_amount_ck CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991),
  CONSTRAINT shop_wallet_withdrawals_state_ck CHECK (state IN ('PENDING', 'PROCESSING', 'RECONCILIATION', 'PAID', 'CANCELLED')),
  CONSTRAINT shop_wallet_withdrawals_version_ck CHECK (version >= 1),
  CONSTRAINT shop_wallet_withdrawals_bank_code_ck CHECK (bank_code ~ '^[A-Z0-9]{2,16}$'),
  CONSTRAINT shop_wallet_withdrawals_number_ck CHECK (account_number ~ '^[0-9]{6,20}$'),
  CONSTRAINT shop_wallet_withdrawals_holder_ck CHECK (length(btrim(account_holder)) >= 1),
  CONSTRAINT shop_wallet_withdrawals_reason_ck CHECK (reconciliation_reason IS NULL OR reconciliation_reason IN ('UNKNOWN_OUTCOME', 'AMOUNT_MISMATCH', 'DESTINATION_MISMATCH', 'TAKEOVER_NEEDED')),
  CONSTRAINT shop_wallet_withdrawals_outcome_ck CHECK (outcome IS NULL OR outcome IN ('PAID', 'CANCELLED_BY_SHOP', 'CONFIRMED_NOT_SENT_FINAL')),
  CONSTRAINT shop_wallet_withdrawals_time_order_ck CHECK (updated_at >= created_at AND (resolved_at IS NULL OR resolved_at >= created_at)),
  CONSTRAINT shop_wallet_withdrawals_claim_ck CHECK (
    (processing_owner_user_id IS NULL AND processing_attempt_id IS NULL AND processing_started_at IS NULL)
    OR (processing_owner_user_id IS NOT NULL AND processing_attempt_id IS NOT NULL AND processing_started_at IS NOT NULL)
  ),
  CONSTRAINT shop_wallet_withdrawals_reconciliation_ck CHECK (
    (reconciliation_reason IS NULL AND reconciliation_reported_by_user_id IS NULL AND reconciliation_reported_at IS NULL)
    OR (reconciliation_reason IS NOT NULL AND reconciliation_reported_by_user_id IS NOT NULL AND reconciliation_reported_at IS NOT NULL)
  ),
  CONSTRAINT shop_wallet_withdrawals_resolution_ck CHECK (
    (resolved_at IS NULL AND resolved_by_user_id IS NULL AND outcome IS NULL)
    OR (resolved_at IS NOT NULL AND resolved_by_user_id IS NOT NULL AND outcome IS NOT NULL)
  ),
  CONSTRAINT shop_wallet_withdrawals_state_fields_ck CHECK (
    (state = 'PENDING' AND processing_owner_user_id IS NULL AND reconciliation_reason IS NULL AND bank_record_id IS NULL AND resolved_at IS NULL AND paid_at IS NULL)
    OR (state = 'PROCESSING' AND processing_owner_user_id IS NOT NULL AND reconciliation_reason IS NULL AND bank_record_id IS NULL AND resolved_at IS NULL AND paid_at IS NULL)
    OR (state = 'RECONCILIATION' AND processing_owner_user_id IS NOT NULL AND reconciliation_reason IS NOT NULL AND resolved_at IS NULL AND paid_at IS NULL)
    -- A final state names its outcome, who settled it and when: every term is written so that a NULL can never make the CHECK pass (a NULL comparison alone would).
    OR (state = 'PAID' AND processing_owner_user_id IS NOT NULL AND bank_record_id IS NOT NULL AND outcome IS NOT NULL AND outcome = 'PAID' AND paid_at IS NOT NULL
        AND resolved_at IS NOT NULL AND resolved_by_user_id IS NOT NULL)
    OR (state = 'CANCELLED' AND bank_record_id IS NULL AND paid_at IS NULL AND outcome IS NOT NULL AND resolved_at IS NOT NULL AND resolved_by_user_id IS NOT NULL AND (
          (outcome = 'CANCELLED_BY_SHOP' AND processing_owner_user_id IS NULL AND reconciliation_reason IS NULL)
          OR (outcome = 'CONFIRMED_NOT_SENT_FINAL' AND processing_owner_user_id IS NOT NULL AND reconciliation_reason IS NOT NULL)))
  )
);
CREATE INDEX shop_wallet_withdrawals_shop_idx ON app.shop_wallet_withdrawals (shop_id, created_at DESC);
CREATE INDEX shop_wallet_withdrawals_state_idx ON app.shop_wallet_withdrawals (state, created_at DESC);

CREATE FUNCTION app.shop_wallet_withdrawals_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'SHOP_WITHDRAWAL_MUST_START_PENDING' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.withdrawal_id <> OLD.withdrawal_id OR NEW.wallet_id <> OLD.wallet_id OR NEW.shop_id <> OLD.shop_id OR NEW.amount_vnd <> OLD.amount_vnd
     OR NEW.bank_code <> OLD.bank_code OR NEW.bank_name <> OLD.bank_name OR NEW.account_number <> OLD.account_number OR NEW.account_holder <> OLD.account_holder
     OR NEW.bank_snapshot_at <> OLD.bank_snapshot_at OR NEW.bank_verified_at <> OLD.bank_verified_at
     OR NEW.created_by_user_id <> OLD.created_by_user_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT ((OLD.state = 'PENDING' AND NEW.state IN ('PROCESSING', 'CANCELLED'))
       OR (OLD.state = 'PROCESSING' AND NEW.state IN ('PAID', 'RECONCILIATION'))
       OR (OLD.state = 'RECONCILIATION' AND NEW.state IN ('RECONCILIATION', 'PAID', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_TRANSITION_REFUSED: % -> %', OLD.state, NEW.state USING ERRCODE = 'restrict_violation';
  END IF;
  -- Once written, the claim, the reconciliation reason and the outgoing record are never rewritten.
  IF (OLD.processing_owner_user_id IS NOT NULL AND (NEW.processing_owner_user_id IS DISTINCT FROM OLD.processing_owner_user_id OR NEW.processing_attempt_id IS DISTINCT FROM OLD.processing_attempt_id))
     OR (OLD.bank_record_id IS NOT NULL AND NEW.bank_record_id IS DISTINCT FROM OLD.bank_record_id) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_CLAIM_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_withdrawals_guard BEFORE INSERT OR UPDATE ON app.shop_wallet_withdrawals FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawals_guard();
CREATE TRIGGER shop_wallet_withdrawals_no_delete BEFORE DELETE OR TRUNCATE ON app.shop_wallet_withdrawals FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_delete();

CREATE TABLE app.shop_wallet_withdrawal_events (
  event_id uuid NOT NULL,
  withdrawal_id uuid NOT NULL,
  kind varchar(32) NOT NULL,
  from_state varchar(14),
  to_state varchar(14) NOT NULL,
  actor_user_id uuid NOT NULL,
  reason_code varchar(32),
  withdrawal_version bigint NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_withdrawal_events_pkey PRIMARY KEY (event_id),
  CONSTRAINT shop_wallet_withdrawal_events_withdrawal_fk FOREIGN KEY (withdrawal_id) REFERENCES app.shop_wallet_withdrawals (withdrawal_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawal_events_actor_fk FOREIGN KEY (actor_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawal_events_kind_ck CHECK (kind IN ('CREATED', 'CANCELLED', 'PROCESSING_STARTED', 'PAID', 'RECONCILIATION_REPORTED', 'RECONCILIATION_UNKNOWN', 'RECONCILED_PAID', 'RECONCILED_NOT_SENT')),
  CONSTRAINT shop_wallet_withdrawal_events_reason_ck CHECK (reason_code IS NULL OR reason_code ~ '^[A-Z0-9_]{2,32}$'),
  CONSTRAINT shop_wallet_withdrawal_events_version_ck CHECK (withdrawal_version >= 1)
);
CREATE TRIGGER shop_wallet_withdrawal_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_withdrawal_events FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

-- ---------------------------------------------------------------------------------------------------
-- 4. The outgoing bank transaction (OUT). Its identity (bank, system account, transaction id) is CLAIMED in the same registry as every money-in and every Shipper
-- payout, under its own owner kind 'SHOP_OUT': a transaction already recorded by anyone (a Shipper payout, a shop top-up, another shop payout) refuses this
-- insert, and a later credit of the same identity is refused by that claim too.
-- ---------------------------------------------------------------------------------------------------
-- The registry that EVERY bank transaction passes through is app.business_bank_receipts (primary key (bank, system account, transaction id)): the Shipper's wallet
-- records (money in and out) enter it by trigger, and an Administrator's SHOP_PAYMENT confirmation inserts into it. A shop payout enters it too (source kind
-- SHOP_WALLET_OUT, in the same statement as the payout), so the payout and a SHOP_PAYMENT or a Shipper record of the same bank transaction race for the SAME unique
-- key in the database, whichever order and even concurrently: the second one waits for the first to commit and is then refused.
ALTER TABLE app.business_bank_receipts DROP CONSTRAINT business_bank_receipts_source_kind_check;
ALTER TABLE app.business_bank_receipts ADD CONSTRAINT business_bank_receipts_source_kind_check CHECK (source_kind IN ('WALLET', 'SHOP_PAYMENT', 'SHOP_WALLET_OUT'));

ALTER TABLE app.wallet_bank_transaction_claims DROP CONSTRAINT wallet_bank_transaction_claims_owner_ck;
ALTER TABLE app.wallet_bank_transaction_claims ADD CONSTRAINT wallet_bank_transaction_claims_owner_ck CHECK (owner_kind IN ('DRIVER', 'SHOP', 'SHOP_OUT'));

CREATE TABLE app.shop_wallet_withdrawal_payouts (
  payout_id uuid NOT NULL,
  withdrawal_id uuid NOT NULL,
  bank_id varchar(16) NOT NULL,
  system_account_id uuid NOT NULL,
  canonical_transaction_id varchar(128) NOT NULL,
  amount_vnd bigint NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_withdrawal_payouts_pkey PRIMARY KEY (payout_id),
  CONSTRAINT shop_wallet_withdrawal_payouts_withdrawal_fk FOREIGN KEY (withdrawal_id) REFERENCES app.shop_wallet_withdrawals (withdrawal_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawal_payouts_withdrawal_uq UNIQUE (withdrawal_id),
  CONSTRAINT shop_wallet_withdrawal_payouts_identity_uq UNIQUE (bank_id, system_account_id, canonical_transaction_id),
  CONSTRAINT shop_wallet_withdrawal_payouts_txid_ck CHECK (canonical_transaction_id ~ '^[^[:space:][:cntrl:]]([^[:cntrl:]]*[^[:space:][:cntrl:]])?$' AND length(canonical_transaction_id) <= 128),
  CONSTRAINT shop_wallet_withdrawal_payouts_amount_ck CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991)
);
CREATE TRIGGER shop_wallet_withdrawal_payouts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_withdrawal_payouts FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

CREATE FUNCTION app.shop_wallet_withdrawal_payouts_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  current_state varchar;
BEGIN
  -- An OUT record is admitted only for a withdrawal that is being paid by hand (PROCESSING) or is being reconciled.
  SELECT w.state INTO current_state FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = NEW.withdrawal_id;
  IF NOT FOUND OR current_state NOT IN ('PROCESSING', 'RECONCILIATION') THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_PAYOUT_REFUSED: the withdrawal is not being paid' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM app.wallet_bank_transaction_claim(NEW.bank_id, NEW.system_account_id, NEW.canonical_transaction_id, 'SHOP_OUT');
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_withdrawal_payouts_gate BEFORE INSERT ON app.shop_wallet_withdrawal_payouts FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawal_payouts_gate();

CREATE FUNCTION app.shop_wallet_withdrawal_payouts_receipt() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  -- A plain INSERT: a bank transaction already in the registry raises unique_violation on business_bank_receipts_pkey and the whole command rolls back.
  INSERT INTO app.business_bank_receipts (bank_id, system_account_id, canonical_transaction_id, source_kind, source_id, amount_vnd, received_at)
    VALUES (NEW.bank_id, NEW.system_account_id, NEW.canonical_transaction_id, 'SHOP_WALLET_OUT', NEW.payout_id, NEW.amount_vnd, NEW.occurred_at);
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_withdrawal_payouts_receipt AFTER INSERT ON app.shop_wallet_withdrawal_payouts FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawal_payouts_receipt();

-- ---------------------------------------------------------------------------------------------------
-- 5. The ledger: WITHDRAW_DEBIT (at creation) and WITHDRAW_REFUND (cancel / certainly not sent)
-- ---------------------------------------------------------------------------------------------------
ALTER TABLE app.shop_wallet_ledger_entries ADD COLUMN withdrawal_id uuid;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_kind_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_delta_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_source_ck;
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
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_withdrawal_fk FOREIGN KEY (withdrawal_id, wallet_id)
  REFERENCES app.shop_wallet_withdrawals (withdrawal_id, wallet_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX shop_wallet_ledger_withdrawal_kind_uq ON app.shop_wallet_ledger_entries (withdrawal_id, entry_kind) WHERE withdrawal_id IS NOT NULL;

-- The commit-time rule of a withdrawal and its money: exactly one WITHDRAW_DEBIT of its amount; exactly one WITHDRAW_REFUND of its amount if and only if it is
-- CANCELLED; PAID has its payout of exactly its amount; a withdrawal that was cancelled by "certainly not sent" has none. (balance = SUM(ledger) stays proved by
-- app.shop_wallet_assert_invariants, which counts every ledger entry.)
CREATE FUNCTION app.shop_wallet_withdrawal_assert(target uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  w app.shop_wallet_withdrawals%ROWTYPE;
  debits integer;
  refunds integer;
  payout_amount bigint;
  payouts integer;
BEGIN
  SELECT * INTO w FROM app.shop_wallet_withdrawals x WHERE x.withdrawal_id = target;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*) INTO debits FROM app.shop_wallet_ledger_entries l WHERE l.withdrawal_id = target AND l.entry_kind = 'WITHDRAW_DEBIT' AND l.delta_vnd = -w.amount_vnd AND l.wallet_id = w.wallet_id;
  SELECT count(*) INTO refunds FROM app.shop_wallet_ledger_entries l WHERE l.withdrawal_id = target AND l.entry_kind = 'WITHDRAW_REFUND' AND l.delta_vnd = w.amount_vnd AND l.wallet_id = w.wallet_id;
  IF debits <> 1 THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_INVARIANT_VIOLATION: a withdrawal needs exactly one debit of its amount' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF refunds <> (CASE WHEN w.state = 'CANCELLED' THEN 1 ELSE 0 END)
     OR (SELECT count(*) FROM app.shop_wallet_ledger_entries l WHERE l.withdrawal_id = target) <> 1 + refunds THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_INVARIANT_VIOLATION: the refund exists if and only if the withdrawal is cancelled' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*), COALESCE(max(p.amount_vnd), 0) INTO payouts, payout_amount FROM app.shop_wallet_withdrawal_payouts p WHERE p.withdrawal_id = target;
  IF (w.state = 'PAID' AND (payouts <> 1 OR payout_amount <> w.amount_vnd)) OR (w.state = 'CANCELLED' AND payouts <> 0) OR (w.state IN ('PENDING', 'PROCESSING') AND payouts <> 0) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_INVARIANT_VIOLATION: the outgoing payout and the state disagree' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.bank_record_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_withdrawal_payouts p WHERE p.payout_id = w.bank_record_id AND p.withdrawal_id = target) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_INVARIANT_VIOLATION: the attached payout is not this withdrawal''s' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;
CREATE FUNCTION app.shop_wallet_withdrawal_assert_trigger() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.shop_wallet_withdrawal_assert(NEW.withdrawal_id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shop_wallet_withdrawals_assert AFTER INSERT OR UPDATE ON app.shop_wallet_withdrawals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawal_assert_trigger();
CREATE CONSTRAINT TRIGGER shop_wallet_withdrawal_ledger_assert AFTER INSERT ON app.shop_wallet_ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.withdrawal_id IS NOT NULL) EXECUTE FUNCTION app.shop_wallet_withdrawal_assert_trigger();
CREATE CONSTRAINT TRIGGER shop_wallet_withdrawal_payouts_assert AFTER INSERT ON app.shop_wallet_withdrawal_payouts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawal_assert_trigger();

-- Down Migration
-- Only for disposable test or experimental databases. Refused (data untouched) when any shop withdrawal, payout or shop bank account row exists.
LOCK TABLE app.shop_bank_accounts, app.shop_wallet_withdrawals, app.shop_wallet_withdrawal_events, app.shop_wallet_withdrawal_payouts, app.shop_wallet_ledger_entries,
  app.wallet_fee_parameters, app.wallet_bank_transaction_claims, app.business_bank_receipts IN ACCESS EXCLUSIVE MODE;
DO $latch$
DECLARE
  rows_found bigint;
BEGIN
  SELECT (SELECT count(*) FROM app.shop_bank_accounts) + (SELECT count(*) FROM app.shop_wallet_withdrawals) + (SELECT count(*) FROM app.shop_wallet_withdrawal_events)
       + (SELECT count(*) FROM app.shop_wallet_withdrawal_payouts) + (SELECT count(*) FROM app.shop_wallet_ledger_entries WHERE withdrawal_id IS NOT NULL)
       + (SELECT count(*) FROM app.wallet_bank_transaction_claims WHERE owner_kind = 'SHOP_OUT')
       + (SELECT count(*) FROM app.business_bank_receipts WHERE source_kind = 'SHOP_WALLET_OUT')
    INTO rows_found;
  IF rows_found > 0 THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_DOWN_REFUSED: % shop withdrawal row(s) exist; money history is never dropped', rows_found USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$latch$;
DROP TRIGGER shop_wallet_withdrawal_payouts_assert ON app.shop_wallet_withdrawal_payouts;
DROP TRIGGER shop_wallet_withdrawal_ledger_assert ON app.shop_wallet_ledger_entries;
DROP TRIGGER shop_wallet_withdrawals_assert ON app.shop_wallet_withdrawals;
DROP FUNCTION app.shop_wallet_withdrawal_assert_trigger();
DROP FUNCTION app.shop_wallet_withdrawal_assert(uuid);
DROP INDEX app.shop_wallet_ledger_withdrawal_kind_uq;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_withdrawal_fk;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_source_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_delta_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP CONSTRAINT shop_wallet_ledger_entries_kind_ck;
ALTER TABLE app.shop_wallet_ledger_entries DROP COLUMN withdrawal_id;
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_kind_ck CHECK (entry_kind IN ('TOPUP', 'MONTH_DEBIT'));
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_delta_ck CHECK (
  delta_vnd BETWEEN -9007199254740991 AND 9007199254740991
  AND ((entry_kind = 'TOPUP' AND delta_vnd > 0) OR (entry_kind = 'MONTH_DEBIT' AND delta_vnd < 0))
);
ALTER TABLE app.shop_wallet_ledger_entries ADD CONSTRAINT shop_wallet_ledger_entries_source_ck CHECK (
  (entry_kind = 'TOPUP' AND topup_id IS NOT NULL AND settlement_id IS NULL) OR (entry_kind = 'MONTH_DEBIT' AND settlement_id IS NOT NULL AND topup_id IS NULL)
);
DROP TRIGGER shop_wallet_withdrawal_payouts_receipt ON app.shop_wallet_withdrawal_payouts;
DROP FUNCTION app.shop_wallet_withdrawal_payouts_receipt();
DROP TRIGGER shop_wallet_withdrawal_payouts_gate ON app.shop_wallet_withdrawal_payouts;
DROP FUNCTION app.shop_wallet_withdrawal_payouts_gate();
DROP TABLE app.shop_wallet_withdrawal_payouts;
ALTER TABLE app.wallet_bank_transaction_claims DROP CONSTRAINT wallet_bank_transaction_claims_owner_ck;
ALTER TABLE app.wallet_bank_transaction_claims ADD CONSTRAINT wallet_bank_transaction_claims_owner_ck CHECK (owner_kind IN ('DRIVER', 'SHOP'));
ALTER TABLE app.business_bank_receipts DROP CONSTRAINT business_bank_receipts_source_kind_check;
ALTER TABLE app.business_bank_receipts ADD CONSTRAINT business_bank_receipts_source_kind_check CHECK (source_kind IN ('WALLET', 'SHOP_PAYMENT'));
DROP TABLE app.shop_wallet_withdrawal_events;
DROP TRIGGER shop_wallet_withdrawals_guard ON app.shop_wallet_withdrawals;
DROP FUNCTION app.shop_wallet_withdrawals_guard();
DROP TABLE app.shop_wallet_withdrawals;
DROP TABLE app.shop_bank_accounts;
DELETE FROM app.wallet_fee_parameter_changes WHERE param_key = 'shop_withdrawal_min_vnd';
DELETE FROM app.wallet_fee_parameters WHERE param_key = 'shop_withdrawal_min_vnd';
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_withdrawal_min_ck;
ALTER TABLE app.wallet_fee_parameters DROP CONSTRAINT wallet_fee_parameters_key_ck;
ALTER TABLE app.wallet_fee_parameters ADD CONSTRAINT wallet_fee_parameters_key_ck CHECK (param_key IN
  ('shipper_monthly_promo_vnd', 'shop_monthly_promo_vnd', 'shop_fee_per_order_vnd', 'shop_topup_min_vnd', 'shipper_promo_refund_min_orders', 'shipper_promo_refund_percent'));
