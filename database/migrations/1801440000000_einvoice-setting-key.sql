-- Up Migration
ALTER TABLE app.system_settings DROP CONSTRAINT IF EXISTS system_settings_key_ck;
ALTER TABLE app.system_settings ADD CONSTRAINT system_settings_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled', 'einvoice_enabled'));
ALTER TABLE app.system_setting_changes DROP CONSTRAINT IF EXISTS system_setting_changes_key_ck;
ALTER TABLE app.system_setting_changes ADD CONSTRAINT system_setting_changes_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled', 'einvoice_enabled'));

-- Down Migration
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.system_settings WHERE setting_key = 'einvoice_enabled')
    OR EXISTS (SELECT 1 FROM app.system_setting_changes WHERE setting_key = 'einvoice_enabled') THEN
    RAISE EXCEPTION 'Cannot remove the e-invoice setting key while stored values exist';
  END IF;
END $$;
ALTER TABLE app.system_settings DROP CONSTRAINT IF EXISTS system_settings_key_ck;
ALTER TABLE app.system_settings ADD CONSTRAINT system_settings_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled'));
ALTER TABLE app.system_setting_changes DROP CONSTRAINT IF EXISTS system_setting_changes_key_ck;
ALTER TABLE app.system_setting_changes ADD CONSTRAINT system_setting_changes_key_ck CHECK (setting_key IN ('otp_registration_enabled', 'otp_password_reset_enabled', 'ranking_enabled', 'remember_phone_enabled', 'menu_moderation_enabled', 'zalo_ordering_enabled'));
