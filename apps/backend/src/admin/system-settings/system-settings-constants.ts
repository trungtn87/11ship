
export const OTP_REGISTRATION_ENABLED = 'otp_registration_enabled';
export const OTP_PASSWORD_RESET_ENABLED = 'otp_password_reset_enabled';

export const MARKET_MODERATION_ENABLED = 'market_moderation_enabled';
export const MARKET_ENABLED = 'market_enabled';
export const RANKING_ENABLED = 'ranking_enabled';
export const REMEMBER_PHONE_ENABLED = 'remember_phone_enabled';
export const MENU_MODERATION_ENABLED = 'menu_moderation_enabled';
export const ZALO_ORDERING_ENABLED = 'zalo_ordering_enabled';
export const EINVOICE_ENABLED = 'einvoice_enabled';

export const PHONE_VERIFICATION_KEYS = [OTP_REGISTRATION_ENABLED, OTP_PASSWORD_RESET_ENABLED] as const;
export const MARKET_KEYS = [MARKET_ENABLED, MARKET_MODERATION_ENABLED] as const;
export const RANKING_KEYS = [RANKING_ENABLED] as const;
export const REMEMBER_PHONE_KEYS = [REMEMBER_PHONE_ENABLED] as const;
export const MENU_MODERATION_KEYS = [MENU_MODERATION_ENABLED] as const;
export const ZALO_ORDERING_KEYS = [ZALO_ORDERING_ENABLED] as const;
export const EINVOICE_KEYS = [EINVOICE_ENABLED] as const;
export type SystemSettingKey = (typeof PHONE_VERIFICATION_KEYS)[number] | (typeof MARKET_KEYS)[number] | (typeof RANKING_KEYS)[number] | (typeof REMEMBER_PHONE_KEYS)[number] | (typeof MENU_MODERATION_KEYS)[number] | (typeof ZALO_ORDERING_KEYS)[number] | (typeof EINVOICE_KEYS)[number];

export const SYSTEM_SETTING_DEFAULTS: Readonly<Record<SystemSettingKey, boolean>> = Object.freeze({
  [OTP_REGISTRATION_ENABLED]: true,
  [OTP_PASSWORD_RESET_ENABLED]: true,
  [MARKET_ENABLED]: false,
  [MARKET_MODERATION_ENABLED]: false,
  [RANKING_ENABLED]: false,
  [REMEMBER_PHONE_ENABLED]: false,
  [MENU_MODERATION_ENABLED]: false,
  [ZALO_ORDERING_ENABLED]: false,
  [EINVOICE_ENABLED]: false,
});

export const SYSTEM_SETTING_AUDIT_ACTION = 'admin.system_setting.update.v1';
export const SYSTEM_SETTING_OPERATION_ID = 'admin.system_setting.update.v1';
export const SYSTEM_SETTING_RESOURCE = 'system_setting';
export const SYSTEM_SETTING_HISTORY_LIMIT = 20;
export const PHONE_VERIFICATION_SETTINGS_GROUP = 'phone_verification';
export const MARKET_SETTINGS_GROUP = 'market';
export const RANKING_SETTINGS_GROUP = 'ranking';
export const MARKET_SETTING_ACTION = 'admin.market_setting.update.v1';
export const RANKING_SETTING_ACTION = 'admin.ranking_setting.update.v1';
export const REMEMBER_PHONE_SETTINGS_GROUP = 'remember_phone';
export const REMEMBER_PHONE_SETTING_ACTION = 'admin.remember_phone_setting.update.v1';
export const MENU_MODERATION_SETTINGS_GROUP = 'menu_moderation';
export const MENU_MODERATION_SETTING_ACTION = 'admin.menu_moderation_setting.update.v1';
export const ZALO_ORDERING_SETTINGS_GROUP = 'zalo_ordering';
export const ZALO_ORDERING_SETTING_ACTION = 'admin.zalo_ordering_setting.update.v1';
export const EINVOICE_SETTINGS_GROUP = 'einvoice';
export const EINVOICE_SETTING_ACTION = 'admin.einvoice_setting.update.v1';
