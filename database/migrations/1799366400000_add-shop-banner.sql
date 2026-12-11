-- Up Migration
ALTER TABLE app.shops ADD COLUMN banner jsonb;
ALTER TABLE app.shops ADD CONSTRAINT shops_banner_shape CHECK (
  banner IS NULL OR (jsonb_typeof(banner) = 'object'
    AND banner ? 'content_type' AND banner ? 'data_base64'
    AND banner->>'content_type' IN ('image/png', 'image/jpeg', 'image/webp')
    AND jsonb_typeof(banner->'data_base64') = 'string'
    AND length(banner->>'data_base64') BETWEEN 1 AND 1398104)
);

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.shops WHERE banner IS NOT NULL) THEN
    RAISE EXCEPTION 'Cannot remove shop banners while stored banners exist';
  END IF;
END $$;
ALTER TABLE app.shops DROP COLUMN banner;
