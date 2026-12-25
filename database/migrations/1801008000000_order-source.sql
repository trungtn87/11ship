-- Up Migration
ALTER TABLE app.orders
  ADD COLUMN source text NOT NULL DEFAULT 'APP',
  ADD CONSTRAINT orders_source_ck CHECK (source IN ('APP', 'ZALO'));

-- Down Migration
ALTER TABLE app.orders
  DROP CONSTRAINT orders_source_ck,
  DROP COLUMN source;
