-- Up Migration
CREATE TABLE app.shop_short_links (
  shop_id uuid NOT NULL,
  slug varchar(60) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shop_short_links_pkey PRIMARY KEY (shop_id),
  CONSTRAINT shop_short_links_slug_uq UNIQUE (slug),
  CONSTRAINT shop_short_links_shop_fk FOREIGN KEY (shop_id) REFERENCES app.shops (shop_id),
  CONSTRAINT shop_short_links_slug_ck CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 3 AND 60)
);

-- Down Migration
DROP TABLE app.shop_short_links;
