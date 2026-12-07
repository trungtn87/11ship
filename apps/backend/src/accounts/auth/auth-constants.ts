// Fixed vocabulary and constants of Auth Core (M01-A1). Nothing here is configuration: the values are part of
// the locked contract (ADR-002, ADR-003 section 13 and docs/tasks/M01-A1-auth-core.md) and are deliberately
// not readable from the environment.

/**
 * The business roles A1 may select. PLATFORM and EXTERNAL are driver classifications and ADMIN/SYSTEM are
 * administrative levels: none of them is an Auth role, and none can be selected through role/select.
 * Sorted, so the list can be returned as is.
 */
export const SUPPORTED_ROLES = ['DRIVER', 'SHOP'] as const;
export type SupportedRole = (typeof SUPPORTED_ROLES)[number];

export function isSupportedRole(value: unknown): value is SupportedRole {
  return typeof value === 'string' && (SUPPORTED_ROLES as readonly string[]).includes(value);
}

/**
 * M01.02: the storage role of a customer. It is deliberately NOT part of SUPPORTED_ROLES: the legacy /auth routes
 * (login, me, role/select) keep offering exactly DRIVER and SHOP, so a CUSTOMER row is invisible to them. SHOP stays the
 * storage name of the shop owner; SHOP_OWNER is a public alias of the new client API only and is never stored.
 */
export const CUSTOMER_ROLE = 'CUSTOMER';

/** M01.02: the client apps a consent row may name. Mirrors the schema CHECK user_consents_client_app_ck. */
export const CONSENT_CLIENT_APPS = ['FOOD', 'SHIP'] as const;
export type ConsentClientApp = (typeof CONSENT_CLIENT_APPS)[number];

/** M01.02: grammar of one consent version token. Mirrors the schema CHECKs on terms_version and privacy_version. */
export const CONSENT_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** The only verification purpose A1 issues. */
export const REGISTER_PURPOSE = 'REGISTER';

/** Issue #102: the purpose of the password reset OTP / proof. Kept apart from REGISTER_PURPOSE: neither can be used for the other. */
export const RESET_PASSWORD_PURPOSE = 'RESET_PASSWORD';

/**
 * Owner decision 2026-10-14: the OTP and the proof are bound to the ACCOUNT SCOPE they were issued for. RESET_PASSWORD (above) is the
 * APP_USER reset (11Food / 11Ship); RESET_PASSWORD_ADMIN is the ADMIN_WEB reset (the administration web); RECOVER_ACCOUNT recovers a
 * locked APP_USER account. A proof of one purpose is refused by the others, and the three reach the phone through the same SMS gateway
 * category (the text says "dat lai mat khau").
 */
export const RESET_PASSWORD_ADMIN_PURPOSE = 'RESET_PASSWORD_ADMIN';
export const RECOVER_ACCOUNT_PURPOSE = 'RECOVER_ACCOUNT';

/** OTP: exactly this many ASCII digits, drawn from the operating system CSPRNG. */
export const OTP_LENGTH = 6;

/** Opaque tokens (verification proof, session access token): 32 CSPRNG bytes, base64url, no padding. */
export const TOKEN_BYTES = 32;
export const TOKEN_LENGTH = 43;

/** Domain separators (versioned, so a future change cannot collide with these derivations). */
export const OTP_REQUEST_LOCK_DOMAIN = '11ship.auth.otp.request.v1';
export const OTP_DIGEST_DOMAIN = '11ship.auth.otp.v1';

/** Password length bounds, in characters (code points), as specified by docs 4.2 section 2.4. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Upper bound of one OTP provider call. The provider is called outside any transaction, so a hung provider
 * holds no database resource; the bound only keeps one request from waiting forever. It is an
 * infrastructure safety limit, not a business threshold, and is not configurable.
 */
export const OTP_PROVIDER_TIMEOUT_MS = 5000;

/** Audit action names (dotted, versioned). */
export const AUDIT_ACTIONS = Object.freeze({
  otpVerify: 'auth.otp_verify.v1',
  sessionRevoke: 'auth.session_revoke.v1',
});

/** Outbox event of a completed registration. */
export const USER_REGISTERED_EVENT_TYPE = 'auth.user_registered.v1';
export const USER_REGISTERED_EVENT_SCHEMA_VERSION = 1;

/**
 * Issue #117: every purpose that sends an account OTP SMS. They share ONE cooldown and the same per-phone quota windows, so switching
 * the app (11Food / 11Ship) or the flow (register / forgot password / recovery) never gives a new budget.
 */
export const ACCOUNT_ERASURE_PURPOSE = 'ACCOUNT_DELETE';
/** Shipper bank account change (Owner decision 2026-12-07): the code goes to the account's own registered phone. */
export const DRIVER_BANK_PURPOSE = 'DRIVER_BANK';
/** Shop bank account change (2026-12-07): its OWN purpose, so a shop challenge or proof can never be used for a Shipper bank (and the reverse), and a new request of one role never invalidates a live challenge of the other. */
export const SHOP_BANK_PURPOSE = 'SHOP_BANK';
/** Domain of the bank-content digest a DRIVER_BANK challenge and its proof are bound to. */
export const DRIVER_BANK_BINDING_DOMAIN = '11ship.auth.driver-bank.binding.v1';
/** Domain of the digest for a SHOP bank change: the same OTP mechanism, but a Shipper proof can never be spent on a shop bank (and the reverse). */
export const SHOP_BANK_BINDING_DOMAIN = '11ship.auth.shop-bank.binding.v1';
export const OTP_QUOTA_PURPOSES: readonly string[] = [REGISTER_PURPOSE, RESET_PASSWORD_PURPOSE, RESET_PASSWORD_ADMIN_PURPOSE, RECOVER_ACCOUNT_PURPOSE, ACCOUNT_ERASURE_PURPOSE, DRIVER_BANK_PURPOSE, SHOP_BANK_PURPOSE];
export const OTP_IP_LOCK_DOMAIN = '11ship.auth.otp.ip.v1';
export const OTP_IP_HMAC_DOMAIN = '11ship.auth.otp.ip-identity.v1';
