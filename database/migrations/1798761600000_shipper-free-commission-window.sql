-- Up Migration
-- Shipper commission-free window (SHIPPER_FREE_UNTIL, Owner decision 2026-12-03). An assignment accepted inside the window carries commission 0 and
-- commission_policy 'COMMISSION_FREE': it has NO commission hold and NO commission debit. Everything else is unchanged:
--   * delivery_assignments may now hold 0 (the CHECK is widened from >= 1 to >= 0 only here);
--   * wallet_commission_policies (>= 1) and wallet_holds (> 0) are NOT widened: a policy and a hold are still always positive;
--   * an assignment with commission > 0 still needs exactly its hold (same amount, same status), and a zero assignment must have no hold.
-- Existing rows are untouched: every existing assignment has commission >= 1 and keeps the rules it always had.

ALTER TABLE app.delivery_assignments DROP CONSTRAINT delivery_assignments_commission_ck;
ALTER TABLE app.delivery_assignments ADD CONSTRAINT delivery_assignments_commission_ck CHECK (commission_vnd >= 0 AND commission_vnd <= 9007199254740991);

-- Same invariant as M07, with the commission-free case: 0 means no hold at all; a positive commission needs its hold exactly as before.
CREATE OR REPLACE FUNCTION app.m07_assert_delivery(target_delivery uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  delivery_state varchar;
  active_count integer;
  bad_hold integer;
BEGIN
  SELECT d.state INTO delivery_state FROM app.deliveries d WHERE d.delivery_id = target_delivery;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*) INTO active_count FROM app.delivery_assignments a WHERE a.delivery_id = target_delivery AND a.status = 'ACTIVE';
  IF (delivery_state IN ('accepted', 'location_confirmed', 'delivering', 'picked_up') AND active_count <> 1) OR (delivery_state NOT IN ('accepted', 'location_confirmed', 'delivering', 'picked_up') AND active_count <> 0) THEN
    RAISE EXCEPTION 'DELIVERY_INVARIANT_VIOLATION: state % with % active assignment(s)', delivery_state, active_count USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*) INTO bad_hold
    FROM app.delivery_assignments a
    LEFT JOIN app.wallet_holds h ON h.commission_assignment_id = a.assignment_id
   WHERE a.delivery_id = target_delivery
     AND (
       (a.commission_vnd = 0 AND h.hold_id IS NOT NULL)
       OR (a.commission_vnd > 0 AND (h.hold_id IS NULL
          OR h.amount_vnd <> a.commission_vnd
          OR (a.status = 'ACTIVE' AND h.status <> 'ACTIVE')
          OR (a.status = 'COMPLETED' AND h.status <> 'CAPTURED')
          OR (a.status NOT IN ('ACTIVE', 'COMPLETED') AND h.status <> 'RELEASED'))));
  IF bad_hold > 0 THEN
    RAISE EXCEPTION 'DELIVERY_INVARIANT_VIOLATION: assignment and commission hold disagree' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;

-- Down Migration
-- Refused, data untouched, while ANY commission-free assignment exists: such a row (commission 0) cannot satisfy the restored CHECK, and its history is never dropped.
-- The lock is taken first so no zero-commission row can appear between the check and the restore.
LOCK TABLE app.delivery_assignments IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
DECLARE
  free_rows integer;
BEGIN
  SELECT count(*) INTO free_rows FROM app.delivery_assignments WHERE commission_vnd = 0;
  IF free_rows > 0 THEN
    RAISE EXCEPTION 'SHIPPER_FREE_COMMISSION_DOWN_REFUSED: % commission-free assignment(s) exist; this history is never dropped', free_rows USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END
$guard$;
ALTER TABLE app.delivery_assignments DROP CONSTRAINT delivery_assignments_commission_ck;
ALTER TABLE app.delivery_assignments ADD CONSTRAINT delivery_assignments_commission_ck CHECK (commission_vnd >= 1 AND commission_vnd <= 9007199254740991);
CREATE OR REPLACE FUNCTION app.m07_assert_delivery(target_delivery uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  delivery_state varchar;
  active_count integer;
  bad_hold integer;
BEGIN
  SELECT d.state INTO delivery_state FROM app.deliveries d WHERE d.delivery_id = target_delivery;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*) INTO active_count FROM app.delivery_assignments a WHERE a.delivery_id = target_delivery AND a.status = 'ACTIVE';
  IF (delivery_state IN ('accepted', 'location_confirmed', 'delivering', 'picked_up') AND active_count <> 1) OR (delivery_state NOT IN ('accepted', 'location_confirmed', 'delivering', 'picked_up') AND active_count <> 0) THEN
    RAISE EXCEPTION 'DELIVERY_INVARIANT_VIOLATION: state % with % active assignment(s)', delivery_state, active_count USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT count(*) INTO bad_hold
    FROM app.delivery_assignments a
    LEFT JOIN app.wallet_holds h ON h.commission_assignment_id = a.assignment_id
   WHERE a.delivery_id = target_delivery
     AND (h.hold_id IS NULL
          OR h.amount_vnd <> a.commission_vnd
          OR (a.status = 'ACTIVE' AND h.status <> 'ACTIVE')
          OR (a.status = 'COMPLETED' AND h.status <> 'CAPTURED')
          OR (a.status NOT IN ('ACTIVE', 'COMPLETED') AND h.status <> 'RELEASED'));
  IF bad_hold > 0 THEN
    RAISE EXCEPTION 'DELIVERY_INVARIANT_VIOLATION: assignment and commission hold disagree' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;
