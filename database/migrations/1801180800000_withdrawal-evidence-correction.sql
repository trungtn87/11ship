-- Up Migration
-- Correction of an outgoing record that was filed in reconciliation with wrong evidence, for Shipper withdrawals and shop withdrawals.
-- Nothing is rewritten: the old record stays in its registry and keeps the bank transaction id occupied; a separate append-only row marks it as voided.
-- After the void the withdrawal has no live record, so the same command records the right one (and marks it paid) or concludes the money was returned
-- (the Shipper hold is released, the shop gets a WITHDRAW_REFUND ledger entry). No existing row changes; the previous backend keeps working because it never voids.

ALTER TABLE app.wallet_bank_transactions ADD COLUMN attempt_no integer NOT NULL DEFAULT 1;
ALTER TABLE app.wallet_bank_transactions ADD CONSTRAINT wallet_bank_transactions_attempt_ck CHECK (attempt_no >= 1);
ALTER TABLE app.wallet_bank_transactions DROP CONSTRAINT wallet_bank_transactions_withdrawal_uq;
ALTER TABLE app.wallet_bank_transactions ADD CONSTRAINT wallet_bank_transactions_withdrawal_attempt_uq UNIQUE (withdrawal_id, attempt_no);

CREATE TABLE app.wallet_withdrawal_evidence_voids (
  void_id uuid NOT NULL,
  withdrawal_id uuid NOT NULL,
  bank_record_id uuid NOT NULL,
  reason_code varchar(32) NOT NULL,
  voided_by_user_id uuid NOT NULL,
  voided_at timestamptz NOT NULL,

  CONSTRAINT wallet_withdrawal_evidence_voids_pkey PRIMARY KEY (void_id),
  CONSTRAINT wallet_withdrawal_evidence_voids_record_uq UNIQUE (bank_record_id),
  CONSTRAINT wallet_withdrawal_evidence_voids_withdrawal_fk FOREIGN KEY (withdrawal_id) REFERENCES app.wallet_withdrawals (withdrawal_id) ON DELETE RESTRICT,
  CONSTRAINT wallet_withdrawal_evidence_voids_record_fk FOREIGN KEY (bank_record_id) REFERENCES app.wallet_bank_transactions (bank_record_id) ON DELETE RESTRICT,
  CONSTRAINT wallet_withdrawal_evidence_voids_actor_fk FOREIGN KEY (voided_by_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT wallet_withdrawal_evidence_voids_reason_ck CHECK (reason_code ~ '^[A-Z0-9_]{2,32}$')
);
CREATE INDEX wallet_withdrawal_evidence_voids_withdrawal_idx ON app.wallet_withdrawal_evidence_voids (withdrawal_id);
CREATE TRIGGER wallet_withdrawal_evidence_voids_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.wallet_withdrawal_evidence_voids
  FOR EACH STATEMENT EXECUTE FUNCTION app.wallet_withdrawal_reject_mutation();

CREATE FUNCTION app.wallet_withdrawal_evidence_voids_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.wallet_withdrawals w JOIN app.wallet_bank_transactions b ON b.bank_record_id = w.bank_record_id
     WHERE w.withdrawal_id = NEW.withdrawal_id AND w.state = 'RECONCILIATION' AND w.bank_record_id = NEW.bank_record_id AND b.direction = 'OUT' AND b.withdrawal_id = w.withdrawal_id
  ) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_VOID_REFUSED: only the live outgoing record of a withdrawal in reconciliation can be voided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER wallet_withdrawal_evidence_voids_gate BEFORE INSERT ON app.wallet_withdrawal_evidence_voids
  FOR EACH ROW EXECUTE FUNCTION app.wallet_withdrawal_evidence_voids_gate();

CREATE FUNCTION app.wallet_withdrawal_evidence_voids_assert() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.wallet_withdrawals w WHERE w.withdrawal_id = NEW.withdrawal_id AND w.bank_record_id = NEW.bank_record_id) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_VOID_INCOMPLETE: a voided record must no longer be attached to its withdrawal in the same transaction' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wallet_withdrawal_evidence_voids_assert AFTER INSERT ON app.wallet_withdrawal_evidence_voids
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.wallet_withdrawal_evidence_voids_assert();

CREATE OR REPLACE FUNCTION app.wallet_withdrawals_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM app.driver_wallets WHERE wallet_id = NEW.wallet_id FOR UPDATE;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'WALLET_WITHDRAWAL_MUST_START_PENDING' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.withdrawal_id <> OLD.withdrawal_id OR NEW.wallet_id <> OLD.wallet_id OR NEW.driver_id <> OLD.driver_id OR NEW.hold_id <> OLD.hold_id
     OR NEW.amount_vnd <> OLD.amount_vnd OR NEW.created_by_user_id <> OLD.created_by_user_id OR NEW.created_at <> OLD.created_at
     OR NEW.bank_code <> OLD.bank_code OR NEW.bank_name <> OLD.bank_name OR NEW.account_number <> OLD.account_number OR NEW.account_holder <> OLD.account_holder
     OR NEW.bank_snapshot_at <> OLD.bank_snapshot_at OR NEW.bank_verified_at <> OLD.bank_verified_at THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Written once, never rewritten: the claim, the reconciliation report, the outgoing record and the resolution.
  IF (OLD.processing_owner_user_id IS NOT NULL AND (NEW.processing_owner_user_id IS DISTINCT FROM OLD.processing_owner_user_id OR NEW.processing_attempt_id IS DISTINCT FROM OLD.processing_attempt_id OR NEW.processing_started_at IS DISTINCT FROM OLD.processing_started_at))
     OR (OLD.reconciliation_reason IS NOT NULL AND (NEW.reconciliation_reason IS DISTINCT FROM OLD.reconciliation_reason OR NEW.reconciliation_reported_by_user_id IS DISTINCT FROM OLD.reconciliation_reported_by_user_id OR NEW.reconciliation_reported_at IS DISTINCT FROM OLD.reconciliation_reported_at))
     OR (OLD.bank_record_id IS NOT NULL AND NEW.bank_record_id IS DISTINCT FROM OLD.bank_record_id
         AND NOT (NEW.bank_record_id IS NULL AND OLD.state = 'RECONCILIATION' AND NEW.state = 'RECONCILIATION'
                  AND EXISTS (SELECT 1 FROM app.wallet_withdrawal_evidence_voids v WHERE v.bank_record_id = OLD.bank_record_id))) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_EVIDENCE_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT ((OLD.state = 'PENDING' AND NEW.state IN ('PROCESSING', 'CANCELLED'))
       OR (OLD.state = 'PROCESSING' AND NEW.state IN ('PAID', 'RECONCILIATION'))
       OR (OLD.state = 'RECONCILIATION' AND NEW.state IN ('RECONCILIATION', 'PAID', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_TRANSITION_REFUSED: % -> %', OLD.state, NEW.state USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION app.wallet_bank_transactions_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  receiving boolean;
BEGIN
  SELECT a.can_receive INTO receiving FROM app.system_owned_bank_accounts a
    WHERE a.system_account_id = NEW.system_owned_account_id AND a.bank_id = NEW.bank_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_BANK_ACCOUNT_NOT_FOUND' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.direction = 'OUT' THEN
    IF NOT EXISTS (SELECT 1 FROM app.wallet_withdrawals d WHERE d.withdrawal_id = NEW.withdrawal_id AND d.state IN ('PROCESSING', 'RECONCILIATION') AND d.bank_record_id IS NULL) THEN
      RAISE EXCEPTION 'WALLET_BANK_OUT_NOT_AVAILABLE: an outgoing record needs a withdrawal being processed or reconciled' USING ERRCODE = 'restrict_violation';
    END IF;
    NEW.attempt_no := 1 + (SELECT count(*) FROM app.wallet_withdrawal_evidence_voids v WHERE v.withdrawal_id = NEW.withdrawal_id)::integer;
    RETURN NEW;
  END IF;
  IF receiving IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'WALLET_BANK_ACCOUNT_NOT_RECEIVING' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION app.wallet_withdrawal_assert(target_withdrawal uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  w app.wallet_withdrawals%ROWTYPE;
  hold_status varchar;
  hold_amount bigint;
  hold_wallet uuid;
  hold_purpose varchar;
  hold_source uuid;
  debit_count bigint;
  debit_sum numeric;
  out_direction varchar;
  out_withdrawal uuid;
  out_amount bigint;
  linked uuid;
BEGIN
  SELECT * INTO w FROM app.wallet_withdrawals d WHERE d.withdrawal_id = target_withdrawal;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT h.status, h.amount_vnd, h.wallet_id, h.purpose, h.withdrawal_id INTO hold_status, hold_amount, hold_wallet, hold_purpose, hold_source
    FROM app.wallet_holds h WHERE h.hold_id = w.hold_id;
  IF NOT FOUND OR hold_purpose <> 'WITHDRAWAL' OR hold_source IS DISTINCT FROM w.withdrawal_id OR hold_wallet <> w.wallet_id OR hold_amount <> w.amount_vnd THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a withdrawal needs its own hold of the same wallet and amount' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*), COALESCE(SUM(-l.delta_vnd), 0) INTO debit_count, debit_sum FROM app.wallet_ledger_entries l WHERE l.withdrawal_id = target_withdrawal;
  IF w.state IN ('PENDING', 'PROCESSING', 'RECONCILIATION') AND (hold_status <> 'ACTIVE' OR debit_count <> 0) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: an open withdrawal has an ACTIVE hold and no debit' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.state = 'PAID' AND (hold_status <> 'CAPTURED' OR debit_count <> 1 OR debit_sum <> w.amount_vnd) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a PAID withdrawal has a CAPTURED hold and exactly one debit of its amount' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.state = 'CANCELLED' AND (hold_status <> 'RELEASED' OR debit_count <> 0) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a CANCELLED withdrawal has a RELEASED hold and no debit' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.bank_record_id IS NOT NULL THEN
    SELECT b.direction, b.withdrawal_id, b.amount_vnd INTO out_direction, out_withdrawal, out_amount FROM app.wallet_bank_transactions b WHERE b.bank_record_id = w.bank_record_id;
    IF NOT FOUND OR out_direction <> 'OUT' OR out_withdrawal IS DISTINCT FROM w.withdrawal_id THEN
      RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: the outgoing record and the withdrawal must point at each other' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF w.state = 'PAID' AND out_amount <> w.amount_vnd THEN
      RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a PAID withdrawal needs an outgoing record of exactly its amount' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF w.bank_record_id IS NOT NULL AND EXISTS (SELECT 1 FROM app.wallet_withdrawal_evidence_voids v WHERE v.bank_record_id = w.bank_record_id) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a voided outgoing record cannot stay attached' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT b.bank_record_id INTO linked FROM app.wallet_bank_transactions b
    WHERE b.withdrawal_id = target_withdrawal AND b.bank_record_id IS DISTINCT FROM w.bank_record_id
      AND NOT EXISTS (SELECT 1 FROM app.wallet_withdrawal_evidence_voids v WHERE v.bank_record_id = b.bank_record_id)
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: an outgoing record exists that the withdrawal does not reference' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  PERFORM app.wallet_assert_invariants(w.wallet_id);
END;
$$;

ALTER TABLE app.wallet_withdrawal_events DROP CONSTRAINT wallet_withdrawal_events_kind_ck;
ALTER TABLE app.wallet_withdrawal_events ADD CONSTRAINT wallet_withdrawal_events_kind_ck CHECK (kind IN ('CREATED', 'CANCELLED', 'PROCESSING_STARTED', 'PAID', 'RECONCILIATION_REPORTED', 'RECONCILIATION_UNKNOWN', 'RECONCILED_PAID', 'RECONCILED_NOT_SENT', 'EVIDENCE_VOIDED'));

ALTER TABLE app.shop_wallet_withdrawal_payouts ADD COLUMN attempt_no integer NOT NULL DEFAULT 1;
ALTER TABLE app.shop_wallet_withdrawal_payouts ADD CONSTRAINT shop_wallet_withdrawal_payouts_attempt_ck CHECK (attempt_no >= 1);
ALTER TABLE app.shop_wallet_withdrawal_payouts DROP CONSTRAINT shop_wallet_withdrawal_payouts_withdrawal_uq;
ALTER TABLE app.shop_wallet_withdrawal_payouts ADD CONSTRAINT shop_wallet_withdrawal_payouts_withdrawal_attempt_uq UNIQUE (withdrawal_id, attempt_no);

CREATE TABLE app.shop_wallet_withdrawal_payout_voids (
  void_id uuid NOT NULL,
  withdrawal_id uuid NOT NULL,
  payout_id uuid NOT NULL,
  reason_code varchar(32) NOT NULL,
  voided_by_user_id uuid NOT NULL,
  voided_at timestamptz NOT NULL,

  CONSTRAINT shop_wallet_withdrawal_payout_voids_pkey PRIMARY KEY (void_id),
  CONSTRAINT shop_wallet_withdrawal_payout_voids_payout_uq UNIQUE (payout_id),
  CONSTRAINT shop_wallet_withdrawal_payout_voids_withdrawal_fk FOREIGN KEY (withdrawal_id) REFERENCES app.shop_wallet_withdrawals (withdrawal_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawal_payout_voids_payout_fk FOREIGN KEY (payout_id) REFERENCES app.shop_wallet_withdrawal_payouts (payout_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawal_payout_voids_actor_fk FOREIGN KEY (voided_by_user_id) REFERENCES app.users (user_id) ON DELETE RESTRICT,
  CONSTRAINT shop_wallet_withdrawal_payout_voids_reason_ck CHECK (reason_code ~ '^[A-Z0-9_]{2,32}$')
);
CREATE INDEX shop_wallet_withdrawal_payout_voids_withdrawal_idx ON app.shop_wallet_withdrawal_payout_voids (withdrawal_id);
CREATE TRIGGER shop_wallet_withdrawal_payout_voids_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.shop_wallet_withdrawal_payout_voids
  FOR EACH STATEMENT EXECUTE FUNCTION app.shop_wallet_reject_mutation();

CREATE FUNCTION app.shop_wallet_withdrawal_payout_voids_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.shop_wallet_withdrawals w JOIN app.shop_wallet_withdrawal_payouts p ON p.payout_id = w.bank_record_id
     WHERE w.withdrawal_id = NEW.withdrawal_id AND w.state = 'RECONCILIATION' AND w.bank_record_id = NEW.payout_id AND p.withdrawal_id = w.withdrawal_id
  ) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_VOID_REFUSED: only the live payout of a withdrawal in reconciliation can be voided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_wallet_withdrawal_payout_voids_gate BEFORE INSERT ON app.shop_wallet_withdrawal_payout_voids
  FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawal_payout_voids_gate();

CREATE FUNCTION app.shop_wallet_withdrawal_payout_voids_assert() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = NEW.withdrawal_id AND w.bank_record_id = NEW.payout_id) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_VOID_INCOMPLETE: a voided payout must no longer be attached to its withdrawal in the same transaction' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shop_wallet_withdrawal_payout_voids_assert AFTER INSERT ON app.shop_wallet_withdrawal_payout_voids
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.shop_wallet_withdrawal_payout_voids_assert();

CREATE OR REPLACE FUNCTION app.shop_wallet_withdrawals_guard() RETURNS trigger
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
     OR (OLD.bank_record_id IS NOT NULL AND NEW.bank_record_id IS DISTINCT FROM OLD.bank_record_id
         AND NOT (NEW.bank_record_id IS NULL AND OLD.state = 'RECONCILIATION' AND NEW.state = 'RECONCILIATION'
                  AND EXISTS (SELECT 1 FROM app.shop_wallet_withdrawal_payout_voids v WHERE v.payout_id = OLD.bank_record_id))) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_CLAIM_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION app.shop_wallet_withdrawal_payouts_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  current_state varchar;
BEGIN
  -- An OUT record is admitted only for a withdrawal that is being paid by hand (PROCESSING) or is being reconciled.
  SELECT w.state INTO current_state FROM app.shop_wallet_withdrawals w WHERE w.withdrawal_id = NEW.withdrawal_id;
  IF NOT FOUND OR current_state NOT IN ('PROCESSING', 'RECONCILIATION') THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_PAYOUT_REFUSED: the withdrawal is not being paid' USING ERRCODE = 'restrict_violation';
  END IF;
  NEW.attempt_no := 1 + (SELECT count(*) FROM app.shop_wallet_withdrawal_payout_voids v WHERE v.withdrawal_id = NEW.withdrawal_id)::integer;
  PERFORM app.wallet_bank_transaction_claim(NEW.bank_id, NEW.system_account_id, NEW.canonical_transaction_id, 'SHOP_OUT');
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION app.shop_wallet_withdrawal_assert(target uuid) RETURNS void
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
  SELECT count(*), COALESCE(max(p.amount_vnd), 0) INTO payouts, payout_amount FROM app.shop_wallet_withdrawal_payouts p
    WHERE p.withdrawal_id = target AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_withdrawal_payout_voids v WHERE v.payout_id = p.payout_id);
  IF (w.state = 'PAID' AND (payouts <> 1 OR payout_amount <> w.amount_vnd)) OR (w.state = 'CANCELLED' AND payouts <> 0) OR (w.state IN ('PENDING', 'PROCESSING') AND payouts <> 0) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_INVARIANT_VIOLATION: the outgoing payout and the state disagree' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.bank_record_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_withdrawal_payouts p WHERE p.payout_id = w.bank_record_id AND p.withdrawal_id = target
                  AND NOT EXISTS (SELECT 1 FROM app.shop_wallet_withdrawal_payout_voids v WHERE v.payout_id = p.payout_id)) THEN
    RAISE EXCEPTION 'SHOP_WITHDRAWAL_INVARIANT_VIOLATION: the attached payout is not this withdrawal''s' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;

ALTER TABLE app.shop_wallet_withdrawal_events DROP CONSTRAINT shop_wallet_withdrawal_events_kind_ck;
ALTER TABLE app.shop_wallet_withdrawal_events ADD CONSTRAINT shop_wallet_withdrawal_events_kind_ck CHECK (kind IN ('CREATED', 'CANCELLED', 'PROCESSING_STARTED', 'PAID', 'RECONCILIATION_REPORTED', 'RECONCILIATION_UNKNOWN', 'RECONCILED_PAID', 'RECONCILED_NOT_SENT', 'EVIDENCE_VOIDED'));

-- Down Migration
-- Only for disposable test or experimental databases. Refused (data untouched) when any void row exists, because the old structure cannot describe a voided record.
LOCK TABLE app.wallet_bank_transactions, app.wallet_withdrawal_evidence_voids, app.wallet_withdrawal_events, app.shop_wallet_withdrawal_payouts, app.shop_wallet_withdrawal_payout_voids, app.shop_wallet_withdrawal_events IN ACCESS EXCLUSIVE MODE;
DO $latch$
DECLARE
  rows_found bigint;
BEGIN
  SELECT (SELECT count(*) FROM app.wallet_withdrawal_evidence_voids) + (SELECT count(*) FROM app.shop_wallet_withdrawal_payout_voids)
       + (SELECT count(*) FROM app.wallet_withdrawal_events WHERE kind = 'EVIDENCE_VOIDED') + (SELECT count(*) FROM app.shop_wallet_withdrawal_events WHERE kind = 'EVIDENCE_VOIDED')
    INTO rows_found;
  IF rows_found > 0 THEN
    RAISE EXCEPTION 'WITHDRAWAL_CORRECTION_DOWN_REFUSED: % correction row(s) exist; this history is never dropped', rows_found USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$latch$;
ALTER TABLE app.shop_wallet_withdrawal_events DROP CONSTRAINT shop_wallet_withdrawal_events_kind_ck;
ALTER TABLE app.shop_wallet_withdrawal_events ADD CONSTRAINT shop_wallet_withdrawal_events_kind_ck CHECK (kind IN ('CREATED', 'CANCELLED', 'PROCESSING_STARTED', 'PAID', 'RECONCILIATION_REPORTED', 'RECONCILIATION_UNKNOWN', 'RECONCILED_PAID', 'RECONCILED_NOT_SENT'));
CREATE OR REPLACE FUNCTION app.shop_wallet_withdrawal_assert(target uuid) RETURNS void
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
CREATE OR REPLACE FUNCTION app.shop_wallet_withdrawal_payouts_gate() RETURNS trigger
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
CREATE OR REPLACE FUNCTION app.shop_wallet_withdrawals_guard() RETURNS trigger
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
DROP TRIGGER shop_wallet_withdrawal_payout_voids_assert ON app.shop_wallet_withdrawal_payout_voids;
DROP FUNCTION app.shop_wallet_withdrawal_payout_voids_assert();
DROP TRIGGER shop_wallet_withdrawal_payout_voids_gate ON app.shop_wallet_withdrawal_payout_voids;
DROP FUNCTION app.shop_wallet_withdrawal_payout_voids_gate();
DROP TABLE app.shop_wallet_withdrawal_payout_voids;
ALTER TABLE app.shop_wallet_withdrawal_payouts DROP CONSTRAINT shop_wallet_withdrawal_payouts_withdrawal_attempt_uq;
ALTER TABLE app.shop_wallet_withdrawal_payouts ADD CONSTRAINT shop_wallet_withdrawal_payouts_withdrawal_uq UNIQUE (withdrawal_id);
ALTER TABLE app.shop_wallet_withdrawal_payouts DROP CONSTRAINT shop_wallet_withdrawal_payouts_attempt_ck;
ALTER TABLE app.shop_wallet_withdrawal_payouts DROP COLUMN attempt_no;
ALTER TABLE app.wallet_withdrawal_events DROP CONSTRAINT wallet_withdrawal_events_kind_ck;
ALTER TABLE app.wallet_withdrawal_events ADD CONSTRAINT wallet_withdrawal_events_kind_ck CHECK (kind IN ('CREATED', 'CANCELLED', 'PROCESSING_STARTED', 'PAID', 'RECONCILIATION_REPORTED', 'RECONCILIATION_UNKNOWN', 'RECONCILED_PAID', 'RECONCILED_NOT_SENT'));
CREATE OR REPLACE FUNCTION app.wallet_withdrawal_assert(target_withdrawal uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  w app.wallet_withdrawals%ROWTYPE;
  hold_status varchar;
  hold_amount bigint;
  hold_wallet uuid;
  hold_purpose varchar;
  hold_source uuid;
  debit_count bigint;
  debit_sum numeric;
  out_direction varchar;
  out_withdrawal uuid;
  out_amount bigint;
  linked uuid;
BEGIN
  SELECT * INTO w FROM app.wallet_withdrawals d WHERE d.withdrawal_id = target_withdrawal;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT h.status, h.amount_vnd, h.wallet_id, h.purpose, h.withdrawal_id INTO hold_status, hold_amount, hold_wallet, hold_purpose, hold_source
    FROM app.wallet_holds h WHERE h.hold_id = w.hold_id;
  IF NOT FOUND OR hold_purpose <> 'WITHDRAWAL' OR hold_source IS DISTINCT FROM w.withdrawal_id OR hold_wallet <> w.wallet_id OR hold_amount <> w.amount_vnd THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a withdrawal needs its own hold of the same wallet and amount' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*), COALESCE(SUM(-l.delta_vnd), 0) INTO debit_count, debit_sum FROM app.wallet_ledger_entries l WHERE l.withdrawal_id = target_withdrawal;
  IF w.state IN ('PENDING', 'PROCESSING', 'RECONCILIATION') AND (hold_status <> 'ACTIVE' OR debit_count <> 0) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: an open withdrawal has an ACTIVE hold and no debit' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.state = 'PAID' AND (hold_status <> 'CAPTURED' OR debit_count <> 1 OR debit_sum <> w.amount_vnd) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a PAID withdrawal has a CAPTURED hold and exactly one debit of its amount' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.state = 'CANCELLED' AND (hold_status <> 'RELEASED' OR debit_count <> 0) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a CANCELLED withdrawal has a RELEASED hold and no debit' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF w.bank_record_id IS NOT NULL THEN
    SELECT b.direction, b.withdrawal_id, b.amount_vnd INTO out_direction, out_withdrawal, out_amount FROM app.wallet_bank_transactions b WHERE b.bank_record_id = w.bank_record_id;
    IF NOT FOUND OR out_direction <> 'OUT' OR out_withdrawal IS DISTINCT FROM w.withdrawal_id THEN
      RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: the outgoing record and the withdrawal must point at each other' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF w.state = 'PAID' AND out_amount <> w.amount_vnd THEN
      RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: a PAID withdrawal needs an outgoing record of exactly its amount' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  SELECT b.bank_record_id INTO linked FROM app.wallet_bank_transactions b WHERE b.withdrawal_id = target_withdrawal;
  IF FOUND AND linked IS DISTINCT FROM w.bank_record_id THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_INVARIANT_VIOLATION: an outgoing record exists that the withdrawal does not reference' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  PERFORM app.wallet_assert_invariants(w.wallet_id);
END;
$$;
CREATE OR REPLACE FUNCTION app.wallet_bank_transactions_gate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  receiving boolean;
BEGIN
  SELECT a.can_receive INTO receiving FROM app.system_owned_bank_accounts a
    WHERE a.system_account_id = NEW.system_owned_account_id AND a.bank_id = NEW.bank_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_BANK_ACCOUNT_NOT_FOUND' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.direction = 'OUT' THEN
    IF NOT EXISTS (SELECT 1 FROM app.wallet_withdrawals d WHERE d.withdrawal_id = NEW.withdrawal_id AND d.state IN ('PROCESSING', 'RECONCILIATION') AND d.bank_record_id IS NULL) THEN
      RAISE EXCEPTION 'WALLET_BANK_OUT_NOT_AVAILABLE: an outgoing record needs a withdrawal being processed or reconciled' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF receiving IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'WALLET_BANK_ACCOUNT_NOT_RECEIVING' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION app.wallet_withdrawals_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM app.driver_wallets WHERE wallet_id = NEW.wallet_id FOR UPDATE;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'WALLET_WITHDRAWAL_MUST_START_PENDING' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.withdrawal_id <> OLD.withdrawal_id OR NEW.wallet_id <> OLD.wallet_id OR NEW.driver_id <> OLD.driver_id OR NEW.hold_id <> OLD.hold_id
     OR NEW.amount_vnd <> OLD.amount_vnd OR NEW.created_by_user_id <> OLD.created_by_user_id OR NEW.created_at <> OLD.created_at
     OR NEW.bank_code <> OLD.bank_code OR NEW.bank_name <> OLD.bank_name OR NEW.account_number <> OLD.account_number OR NEW.account_holder <> OLD.account_holder
     OR NEW.bank_snapshot_at <> OLD.bank_snapshot_at OR NEW.bank_verified_at <> OLD.bank_verified_at THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Written once, never rewritten: the claim, the reconciliation report, the outgoing record and the resolution.
  IF (OLD.processing_owner_user_id IS NOT NULL AND (NEW.processing_owner_user_id IS DISTINCT FROM OLD.processing_owner_user_id OR NEW.processing_attempt_id IS DISTINCT FROM OLD.processing_attempt_id OR NEW.processing_started_at IS DISTINCT FROM OLD.processing_started_at))
     OR (OLD.reconciliation_reason IS NOT NULL AND (NEW.reconciliation_reason IS DISTINCT FROM OLD.reconciliation_reason OR NEW.reconciliation_reported_by_user_id IS DISTINCT FROM OLD.reconciliation_reported_by_user_id OR NEW.reconciliation_reported_at IS DISTINCT FROM OLD.reconciliation_reported_at))
     OR (OLD.bank_record_id IS NOT NULL AND NEW.bank_record_id IS DISTINCT FROM OLD.bank_record_id) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_EVIDENCE_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT ((OLD.state = 'PENDING' AND NEW.state IN ('PROCESSING', 'CANCELLED'))
       OR (OLD.state = 'PROCESSING' AND NEW.state IN ('PAID', 'RECONCILIATION'))
       OR (OLD.state = 'RECONCILIATION' AND NEW.state IN ('RECONCILIATION', 'PAID', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_TRANSITION_REFUSED: % -> %', OLD.state, NEW.state USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'WALLET_WITHDRAWAL_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER wallet_withdrawal_evidence_voids_assert ON app.wallet_withdrawal_evidence_voids;
DROP FUNCTION app.wallet_withdrawal_evidence_voids_assert();
DROP TRIGGER wallet_withdrawal_evidence_voids_gate ON app.wallet_withdrawal_evidence_voids;
DROP FUNCTION app.wallet_withdrawal_evidence_voids_gate();
DROP TABLE app.wallet_withdrawal_evidence_voids;
ALTER TABLE app.wallet_bank_transactions DROP CONSTRAINT wallet_bank_transactions_withdrawal_attempt_uq;
ALTER TABLE app.wallet_bank_transactions ADD CONSTRAINT wallet_bank_transactions_withdrawal_uq UNIQUE (withdrawal_id);
ALTER TABLE app.wallet_bank_transactions DROP CONSTRAINT wallet_bank_transactions_attempt_ck;
ALTER TABLE app.wallet_bank_transactions DROP COLUMN attempt_no;
