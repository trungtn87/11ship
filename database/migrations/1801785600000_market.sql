-- Up Migration
ALTER TABLE app.system_settings DROP CONSTRAINT IF EXISTS system_settings_key_ck;
ALTER TABLE app.system_settings ADD CONSTRAINT system_settings_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled', 'einvoice_enabled', 'market_enabled'));
ALTER TABLE app.system_setting_changes DROP CONSTRAINT IF EXISTS system_setting_changes_key_ck;
ALTER TABLE app.system_setting_changes ADD CONSTRAINT system_setting_changes_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled', 'einvoice_enabled', 'market_enabled'));

ALTER TABLE app.deliveries DROP CONSTRAINT deliveries_source_ck,
  ADD CONSTRAINT deliveries_market_source_ck CHECK (source IN ('DIRECT', 'ORDER', 'CUSTOMER', 'MARKET'));

CREATE TABLE app.market_listings (
  id uuid PRIMARY KEY,
  seller uuid NOT NULL REFERENCES app.users(user_id),
  seller_name text NOT NULL,
  area_id uuid NOT NULL REFERENCES app.service_areas(service_area_id),
  pickup jsonb NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
  category text NOT NULL CHECK (category IN ('produce','food','household')),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 400),
  unit text NOT NULL CHECK (length(unit) BETWEEN 1 AND 16),
  price integer NOT NULL CHECK (price BETWEEN 1 AND 10000000),
  stock integer NOT NULL CHECK (stock BETWEEN 1 AND 999),
  image bytea NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 2400000),
  state text NOT NULL CHECK (state IN ('active','hidden','sold','blocked')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  use_by timestamptz,
  CHECK (expires_at > created_at),
  CHECK (use_by IS NULL OR expires_at < use_by),
  UNIQUE (id,seller)
);
CREATE INDEX market_listing_area ON app.market_listings(area_id,expires_at) WHERE state='active';
CREATE INDEX market_listing_owner ON app.market_listings(seller,created_at DESC);
CREATE TABLE app.market_orders (
  id uuid PRIMARY KEY,
  listing_id uuid NOT NULL,
  seller uuid NOT NULL,
  buyer uuid NOT NULL REFERENCES app.users(user_id),
  destination jsonb NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  subtotal integer NOT NULL CHECK (subtotal BETWEEN 1 AND 10000000),
  fee integer NOT NULL CHECK (fee >= 0),
  distance_m integer NOT NULL CHECK (distance_m >= 0),
  note text NOT NULL DEFAULT '',
  reason text,
  state text NOT NULL CHECK (state IN ('pending','confirmed','cancelled','dispatched','reprice')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline timestamptz NOT NULL,
  alerted_stage text,
  CHECK (buyer <> seller),
  FOREIGN KEY (listing_id,seller) REFERENCES app.market_listings(id,seller)
);
CREATE INDEX market_order_alerts ON app.market_orders(deadline)
  WHERE state<>'cancelled' AND (alerted_stage IS NULL OR alerted_stage IN ('pending','confirmed','reprice','retry'));
CREATE INDEX market_order_stock ON app.market_orders(listing_id,state);
CREATE INDEX market_order_buyer ON app.market_orders(buyer,created_at DESC);
CREATE INDEX market_order_seller ON app.market_orders(seller,created_at DESC);
CREATE TABLE app.market_events (
  order_id uuid NOT NULL REFERENCES app.market_orders(id),
  version integer NOT NULL,
  actor uuid NOT NULL REFERENCES app.users(user_id),
  action text NOT NULL CHECK (action IN ('authorize_shipping','accept','reject','cancel','dispatch','approve','reprice')),
  fee integer NOT NULL CHECK (fee >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (order_id,version)
);
CREATE TABLE app.market_delivery_links (
  order_id uuid NOT NULL REFERENCES app.market_orders(id),
  delivery_id uuid NOT NULL PRIMARY KEY REFERENCES app.deliveries(delivery_id),
  attempt integer NOT NULL CHECK (attempt IN (1,2)),
  UNIQUE (order_id,attempt)
);
CREATE TABLE app.market_marks (
  user_id uuid NOT NULL REFERENCES app.users(user_id),
  listing_id uuid NOT NULL REFERENCES app.market_listings(id),
  saved boolean NOT NULL DEFAULT false,
  report text,
  PRIMARY KEY(user_id,listing_id)
);
CREATE VIEW app.market_catalog AS
SELECT l.*, a.name AS area, a.status AS area_status, app.fold_vi(l.title || ' ' || l.seller_name) AS search_text
FROM app.market_listings l JOIN app.service_areas a ON a.service_area_id=l.area_id;
CREATE VIEW app.market_order_state AS
SELECT o.*, CASE WHEN o.state='dispatched' THEN x.delivery_id END AS delivery_id,x.delivery_id AS last_delivery_id,x.attempt,
  CASE WHEN o.state='dispatched' THEN d.fee_vnd END AS actual_fee,
  d.ended_at+interval '5 minutes' AS retry_until,
  CASE WHEN o.state='dispatched' THEN
    CASE WHEN d.state='search_stopped' AND x.attempt=1 AND clock_timestamp()<d.ended_at+interval '5 minutes' THEN 'retry'
      WHEN d.state IN ('search_stopped','cancelled_by_system','cancelled_by_merchant') AND d.picked_up_at IS NULL THEN 'cancelled'
      WHEN d.state IN ('cancelled_by_system','cancelled_by_merchant','failed') THEN 'incident'
      ELSE d.state END
    WHEN o.state<>'cancelled' AND clock_timestamp()>=o.deadline THEN 'expired'
    ELSE o.state END AS stage
FROM app.market_orders o
LEFT JOIN LATERAL (SELECT delivery_id,attempt FROM app.market_delivery_links WHERE order_id=o.id ORDER BY attempt DESC LIMIT 1) x ON true
LEFT JOIN app.deliveries d ON d.delivery_id=x.delivery_id;
CREATE VIEW app.market_stock AS
SELECT l.id,l.stock - COALESCE((SELECT sum(o.quantity) FROM app.market_order_state o
  WHERE o.listing_id=l.id AND o.stage NOT IN ('expired','cancelled')),0)::integer AS available
FROM app.market_listings l;

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.market_listings) OR EXISTS (SELECT 1 FROM app.deliveries WHERE source='MARKET') THEN
    RAISE EXCEPTION 'Cannot remove market with listing history';
  END IF;
END $$;
DROP VIEW IF EXISTS app.market_catalog;
DROP VIEW app.market_stock;
DROP VIEW app.market_order_state;
DROP TABLE app.market_marks;
DROP TABLE app.market_delivery_links;
DROP TABLE IF EXISTS app.market_events;
DROP TABLE app.market_orders;
DROP TABLE app.market_listings;
ALTER TABLE app.deliveries DROP CONSTRAINT deliveries_market_source_ck,
  ADD CONSTRAINT deliveries_source_ck CHECK (source IN ('DIRECT', 'ORDER', 'CUSTOMER'));

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.system_settings WHERE setting_key = 'market_enabled')
    OR EXISTS (SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'market_enabled') THEN
    RAISE EXCEPTION 'Cannot remove the market setting key while stored values exist';
  END IF;
END $$;
ALTER TABLE app.system_settings DROP CONSTRAINT IF EXISTS system_settings_key_ck;
ALTER TABLE app.system_settings ADD CONSTRAINT system_settings_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled', 'einvoice_enabled'));
ALTER TABLE app.system_setting_changes DROP CONSTRAINT IF EXISTS system_setting_changes_key_ck;
ALTER TABLE app.system_setting_changes ADD CONSTRAINT system_setting_changes_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled', 'einvoice_enabled'));
