-- Up Migration
-- Owner decision 2026-12-26 (review c48e483): when an approved address change moves the destination of a delivery whose fee was agreed (fee_mode AGREED), the new approved
-- fee applies. The proposal of the agreement then changes, which the guard never allowed. The guard now lets proposed_fee_vnd change only inside an approved address change
-- (app.address_change_in_progress = on, set by the backend transaction) and only for an AGREED agreement that ends PROPOSED (asked again) or ACCEPTED (the Shipper holding
-- it approved the change). Every other identity column stays immutable. One new event type records it. Forward-only: no row is touched, constraints are only widened.

CREATE OR REPLACE FUNCTION app.shipping_fee_agreements_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'app.shipping_fee_agreements is never deleted (% rejected)', TG_OP USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.agreement_id <> OLD.agreement_id OR NEW.delivery_id <> OLD.delivery_id OR NEW.fee_mode <> OLD.fee_mode OR NEW.payer <> OLD.payer
     OR NEW.base_fee_vnd IS DISTINCT FROM OLD.base_fee_vnd OR NEW.base_policy_version_no IS DISTINCT FROM OLD.base_policy_version_no
     OR NEW.reason_code IS DISTINCT FROM OLD.reason_code OR NEW.reason_note IS DISTINCT FROM OLD.reason_note
     OR (NEW.proposed_fee_vnd IS DISTINCT FROM OLD.proposed_fee_vnd
         AND NOT (OLD.fee_mode = 'AGREED' AND COALESCE(current_setting('app.address_change_in_progress', true), '') = 'on' AND NEW.status IN ('PROPOSED', 'ACCEPTED')))
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.expires_at < OLD.expires_at THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_DEADLINE_NEVER_SHORTENS' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT (
    (OLD.status = 'PROPOSED' AND NEW.status IN ('PROPOSED', 'COUNTERED', 'AWAITING_CUSTOMER', 'ACCEPTED', 'EXPIRED'))
    OR (OLD.status = 'COUNTERED' AND NEW.status IN ('PROPOSED', 'COUNTERED', 'AWAITING_CUSTOMER', 'ACCEPTED', 'EXPIRED'))
    OR (OLD.status = 'AWAITING_CUSTOMER' AND NEW.status IN ('PROPOSED', 'ACCEPTED', 'DECLINED', 'EXPIRED'))
    OR (OLD.status = 'ACCEPTED' AND NEW.status IN ('ACCEPTED', 'LOCKED'))
    OR (OLD.status = 'ACCEPTED' AND NEW.status = 'PROPOSED' AND NEW.fee_mode = 'AGREED')
    OR (OLD.status = 'LOCKED' AND NEW.status = 'LOCKED')
  ) THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_STATUS_TRANSITION' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE app.shipping_fee_agreement_events DROP CONSTRAINT shipping_fee_agreement_events_type_ck;
ALTER TABLE app.shipping_fee_agreement_events ADD CONSTRAINT shipping_fee_agreement_events_type_ck CHECK (event_type IN (
  'STANDARD_CREATED', 'PROPOSED', 'DRIVER_ACCEPTED', 'DRIVER_SKIPPED', 'COUNTERED', 'COUNTER_ACCEPTED', 'COUNTER_REJECTED', 'COUNTER_EXPIRED', 'COUNTER_WITHDRAWN',
  'FEE_REVERTED', 'CUSTOMER_CONFIRMED', 'CUSTOMER_DECLINED', 'EXPIRED', 'LOCKED', 'ADMIN_ADJUSTED', 'DEADLINE_EXTENDED', 'ADDRESS_FEE_APPLIED'
));

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT FROM app.shipping_fee_agreement_events WHERE event_type = 'ADDRESS_FEE_APPLIED') THEN
    RAISE EXCEPTION 'Cannot remove the address fee event while agreements recorded it';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.shipping_fee_agreements_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'app.shipping_fee_agreements is never deleted (% rejected)', TG_OP USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.agreement_id <> OLD.agreement_id OR NEW.delivery_id <> OLD.delivery_id OR NEW.fee_mode <> OLD.fee_mode OR NEW.payer <> OLD.payer
     OR NEW.base_fee_vnd IS DISTINCT FROM OLD.base_fee_vnd OR NEW.base_policy_version_no IS DISTINCT FROM OLD.base_policy_version_no
     OR NEW.reason_code IS DISTINCT FROM OLD.reason_code OR NEW.reason_note IS DISTINCT FROM OLD.reason_note
     OR NEW.proposed_fee_vnd IS DISTINCT FROM OLD.proposed_fee_vnd OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_IDENTITY_IMMUTABLE' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.expires_at < OLD.expires_at THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_DEADLINE_NEVER_SHORTENS' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_VERSION_CONFLICT' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT (
    (OLD.status = 'PROPOSED' AND NEW.status IN ('PROPOSED', 'COUNTERED', 'AWAITING_CUSTOMER', 'ACCEPTED', 'EXPIRED'))
    OR (OLD.status = 'COUNTERED' AND NEW.status IN ('PROPOSED', 'COUNTERED', 'AWAITING_CUSTOMER', 'ACCEPTED', 'EXPIRED'))
    OR (OLD.status = 'AWAITING_CUSTOMER' AND NEW.status IN ('PROPOSED', 'ACCEPTED', 'DECLINED', 'EXPIRED'))
    OR (OLD.status = 'ACCEPTED' AND NEW.status IN ('ACCEPTED', 'LOCKED'))
    OR (OLD.status = 'ACCEPTED' AND NEW.status = 'PROPOSED' AND NEW.fee_mode = 'AGREED')
    OR (OLD.status = 'LOCKED' AND NEW.status = 'LOCKED')
  ) THEN
    RAISE EXCEPTION 'SHIPPING_AGREEMENT_STATUS_TRANSITION' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE app.shipping_fee_agreement_events DROP CONSTRAINT shipping_fee_agreement_events_type_ck;
ALTER TABLE app.shipping_fee_agreement_events ADD CONSTRAINT shipping_fee_agreement_events_type_ck CHECK (event_type IN (
  'STANDARD_CREATED', 'PROPOSED', 'DRIVER_ACCEPTED', 'DRIVER_SKIPPED', 'COUNTERED', 'COUNTER_ACCEPTED', 'COUNTER_REJECTED', 'COUNTER_EXPIRED', 'COUNTER_WITHDRAWN',
  'FEE_REVERTED', 'CUSTOMER_CONFIRMED', 'CUSTOMER_DECLINED', 'EXPIRED', 'LOCKED', 'ADMIN_ADJUSTED', 'DEADLINE_EXTENDED'
));
