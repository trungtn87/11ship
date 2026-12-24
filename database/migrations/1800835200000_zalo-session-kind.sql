-- Up Migration
ALTER TABLE app.sessions DROP CONSTRAINT sessions_auth_method_ck;
ALTER TABLE app.sessions ADD CONSTRAINT sessions_auth_method_ck CHECK (auth_method IN ('LEGACY_DEVICE_PROOF', 'PASSWORD', 'ZALO_MINIAPP'));
ALTER TABLE app.sessions ADD CONSTRAINT sessions_zalo_miniapp_ck
  CHECK ((auth_method = 'ZALO_MINIAPP') = (platform = 'ZALO') AND (auth_method <> 'ZALO_MINIAPP' OR (app = 'FOOD' AND (active_role IS NULL OR active_role = 'CUSTOMER'))));

-- Down Migration
UPDATE app.sessions SET revoked_at = COALESCE(revoked_at, clock_timestamp()), updated_at = clock_timestamp()
  WHERE auth_method = 'ZALO_MINIAPP';
ALTER TABLE app.sessions DROP CONSTRAINT sessions_zalo_miniapp_ck;
ALTER TABLE app.sessions DROP CONSTRAINT sessions_auth_method_ck;
ALTER TABLE app.sessions ADD CONSTRAINT sessions_auth_method_ck CHECK (auth_method IN ('LEGACY_DEVICE_PROOF', 'PASSWORD')) NOT VALID;
