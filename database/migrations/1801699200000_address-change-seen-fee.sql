-- Up Migration

ALTER TABLE app.address_change_requests
  ADD COLUMN customer_seen_fee_vnd bigint,
  ADD COLUMN driver_seen_fee_vnd bigint,
  ADD CONSTRAINT address_change_requests_customer_seen_fee_ck CHECK (customer_seen_fee_vnd IS NULL OR customer_seen_fee_vnd >= 0),
  ADD CONSTRAINT address_change_requests_driver_seen_fee_ck CHECK (driver_seen_fee_vnd IS NULL OR driver_seen_fee_vnd >= 0);

ALTER TABLE app.shipping_fee_agreement_events DROP CONSTRAINT shipping_fee_agreement_events_type_ck;
ALTER TABLE app.shipping_fee_agreement_events ADD CONSTRAINT shipping_fee_agreement_events_type_ck CHECK (event_type IN (
  'STANDARD_CREATED', 'PROPOSED', 'DRIVER_ACCEPTED', 'DRIVER_SKIPPED', 'COUNTERED', 'COUNTER_ACCEPTED', 'COUNTER_REJECTED', 'COUNTER_EXPIRED', 'COUNTER_WITHDRAWN',
  'FEE_REVERTED', 'CUSTOMER_CONFIRMED', 'CUSTOMER_DECLINED', 'EXPIRED', 'LOCKED', 'ADMIN_ADJUSTED', 'DEADLINE_EXTENDED', 'ADDRESS_FEE_APPLIED', 'ADDRESS_FEE_REVISED'
));

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT FROM app.shipping_fee_agreement_events WHERE event_type = 'ADDRESS_FEE_REVISED') THEN
    RAISE EXCEPTION 'Cannot remove the revised address fee event while agreements recorded it';
  END IF;
END;
$$;

ALTER TABLE app.shipping_fee_agreement_events DROP CONSTRAINT shipping_fee_agreement_events_type_ck;
ALTER TABLE app.shipping_fee_agreement_events ADD CONSTRAINT shipping_fee_agreement_events_type_ck CHECK (event_type IN (
  'STANDARD_CREATED', 'PROPOSED', 'DRIVER_ACCEPTED', 'DRIVER_SKIPPED', 'COUNTERED', 'COUNTER_ACCEPTED', 'COUNTER_REJECTED', 'COUNTER_EXPIRED', 'COUNTER_WITHDRAWN',
  'FEE_REVERTED', 'CUSTOMER_CONFIRMED', 'CUSTOMER_DECLINED', 'EXPIRED', 'LOCKED', 'ADMIN_ADJUSTED', 'DEADLINE_EXTENDED', 'ADDRESS_FEE_APPLIED'
));

ALTER TABLE app.address_change_requests
  DROP CONSTRAINT address_change_requests_driver_seen_fee_ck,
  DROP CONSTRAINT address_change_requests_customer_seen_fee_ck,
  DROP COLUMN driver_seen_fee_vnd,
  DROP COLUMN customer_seen_fee_vnd;
