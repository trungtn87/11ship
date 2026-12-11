
export const SUPPORTED_ROLES = ['DRIVER', 'SHOP'] as const;
export type SupportedRole = (typeof SUPPORTED_ROLES)[number];

export function isSupportedRole(value: unknown): value is SupportedRole {
  return typeof value === 'string' && (SUPPORTED_ROLES as readonly string[]).includes(value);
}

export const CUSTOMER_ROLE = 'CUSTOMER';

export const CONSENT_CLIENT_APPS = ['FOOD', 'SHIP'] as const;
export type ConsentClientApp = (typeof CONSENT_CLIENT_APPS)[number];

export const CONSENT_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export const REGISTER_PURPOSE = 'REGISTER';

export const RESET_PASSWORD_PURPOSE = 'RESET_PASSWORD';

export const RESET_PASSWORD_ADMIN_PURPOSE = 'RESET_PASSWORD_ADMIN';
export const RECOVER_ACCOUNT_PURPOSE = 'RECOVER_ACCOUNT';

export const OTP_LENGTH = 6;

export const TOKEN_BYTES = 32;
export const TOKEN_LENGTH = 43;

export const OTP_REQUEST_LOCK_DOMAIN = '11ship.auth.otp.request.v1';
export const OTP_DIGEST_DOMAIN = '11ship.auth.otp.v1';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const OTP_PROVIDER_TIMEOUT_MS = 5000;

export const AUDIT_ACTIONS = Object.freeze({
  otpVerify: 'auth.otp_verify.v1',
  sessionRevoke: 'auth.session_revoke.v1',
});

export const USER_REGISTERED_EVENT_TYPE = 'auth.user_registered.v1';
export const USER_REGISTERED_EVENT_SCHEMA_VERSION = 1;

export const ACCOUNT_ERASURE_PURPOSE = 'ACCOUNT_DELETE';
export const DRIVER_BANK_PURPOSE = 'DRIVER_BANK';
export const SHOP_BANK_PURPOSE = 'SHOP_BANK';
export const DRIVER_BANK_BINDING_DOMAIN = '11ship.auth.driver-bank.binding.v1';
export const SHOP_BANK_BINDING_DOMAIN = '11ship.auth.shop-bank.binding.v1';
export const OTP_QUOTA_PURPOSES: readonly string[] = [REGISTER_PURPOSE, RESET_PASSWORD_PURPOSE, RESET_PASSWORD_ADMIN_PURPOSE, RECOVER_ACCOUNT_PURPOSE, ACCOUNT_ERASURE_PURPOSE, DRIVER_BANK_PURPOSE, SHOP_BANK_PURPOSE];
export const OTP_IP_LOCK_DOMAIN = '11ship.auth.otp.ip.v1';
export const OTP_IP_HMAC_DOMAIN = '11ship.auth.otp.ip-identity.v1';
export const OTP_REGISTER_SUBNET_HMAC_DOMAIN = '11ship.auth.otp.register-subnet.v1';
