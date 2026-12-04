-- Up Migration
-- Preserve the immutable quote at creation. A changed destination has its own table fee
-- to restore if a later negotiation ends when the shipper gives the delivery back.
ALTER TABLE app.shipping_fee_agreements ADD COLUMN address_fee_vnd bigint
  CHECK (address_fee_vnd IS NULL OR (fee_mode = 'STANDARD' AND address_fee_vnd BETWEEN 0 AND 10000000));

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT FROM app.shipping_fee_agreements WHERE address_fee_vnd IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot drop delivery address fees in use';
  END IF;
END;
$$;
ALTER TABLE app.shipping_fee_agreements DROP COLUMN address_fee_vnd;
