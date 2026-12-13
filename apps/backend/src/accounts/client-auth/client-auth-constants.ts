
export const CLIENT_APPS = ['FOOD', 'SHIP'] as const;
export type ClientApp = (typeof CLIENT_APPS)[number];

export const CLIENT_PLATFORMS = ['WEB', 'ANDROID', 'IOS'] as const;
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number];

export function isPasswordMobilePlatform(platform: string | undefined): boolean {
  return platform === 'ANDROID' || platform === 'IOS';
}

export function isClientApp(value: unknown): value is ClientApp {
  return typeof value === 'string' && (CLIENT_APPS as readonly string[]).includes(value);
}

export function isClientPlatform(value: unknown): value is ClientPlatform {
  return typeof value === 'string' && (CLIENT_PLATFORMS as readonly string[]).includes(value);
}

export const CLIENT_REGISTER_SCOPE_TYPE = 'client_verification_proof';
export const CLIENT_REGISTER_OPERATION_ID = 'client.auth.register.v1';

export const CLIENT_REGISTER_AUDIT_ACTION = 'client.auth.register.v1';
export const CLIENT_USER_REGISTERED_EVENT_TYPE = 'client.auth.user_registered.v1';
export const CLIENT_USER_REGISTERED_EVENT_SCHEMA_VERSION = 1;

export const CLIENT_REGISTER_UNVERIFIED_TEST_SCOPE_TYPE = 'client_unverified_test_phone';
export const CLIENT_REGISTER_UNVERIFIED_TEST_OPERATION_ID = 'client.auth.register.unverified_test.v1';
export const CLIENT_REGISTER_UNVERIFIED_TEST_AUDIT_ACTION = 'client.auth.register.unverified_test.v1';

export const CLIENT_REGISTER_UNVERIFIED_SCOPE_TYPE = 'client_unverified_phone';
export const CLIENT_REGISTER_UNVERIFIED_OPERATION_ID = 'client.auth.register.unverified.v1';
export const CLIENT_REGISTER_UNVERIFIED_AUDIT_ACTION = 'client.auth.register.unverified.v1';

export const PUBLIC_CUSTOMER = 'CUSTOMER';
export const PUBLIC_SHOP_OWNER = 'SHOP_OWNER';
export const PUBLIC_DRIVER = 'DRIVER';

export const CLIENT_LOGIN_SCOPE_TYPE = 'client_login';
export const CLIENT_LOGIN_OPERATION_ID = 'client.auth.login.v1';

export const CLIENT_CONTEXT_SCOPE_TYPE = 'client_session';
export const CLIENT_CONTEXT_OPERATION_ID = 'client.auth.context.v1';

export const CLIENT_LOGIN_AUDIT_ACTION = 'client.auth.login.v1';
export const CLIENT_CONTEXT_AUDIT_ACTION = 'client.auth.context.v1';
export const CLIENT_LOGOUT_AUDIT_ACTION = 'client.auth.logout.v1';

