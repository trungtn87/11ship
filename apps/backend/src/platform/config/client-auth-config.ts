import { isLoopbackHost } from '../../integrations/test-sms/test-sms-config';

export const CLIENT_AUTH_TERMS_VERSION_ENV = 'CLIENT_AUTH_TERMS_VERSION';
export const CLIENT_AUTH_PRIVACY_VERSION_ENV = 'CLIENT_AUTH_PRIVACY_VERSION';

const CONSENT_VERSION_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;

export interface ClientAuthConfig {
  readonly termsVersion: string;
  readonly privacyVersion: string;
}

export type ClientAuthConfigResult =
  | { readonly ok: true; readonly config: ClientAuthConfig | undefined }
  | { readonly ok: false; readonly invalid: readonly string[] };

export interface ClientAuthConfigInput {
  readonly appEnv: string | undefined;
  readonly termsRaw: string | undefined;
  readonly privacyRaw: string | undefined;
}

export function parseClientAuth(input: ClientAuthConfigInput): ClientAuthConfigResult {
  const termsSet = input.termsRaw !== undefined;
  const privacySet = input.privacyRaw !== undefined;
  if (!termsSet && !privacySet) {
    return { ok: true, config: undefined };
  }

  if (input.appEnv !== undefined && input.appEnv !== 'development' && input.appEnv !== 'test' && input.appEnv !== 'production') {
    const invalid: string[] = [];
    if (termsSet) {
      invalid.push(CLIENT_AUTH_TERMS_VERSION_ENV);
    }
    if (privacySet) {
      invalid.push(CLIENT_AUTH_PRIVACY_VERSION_ENV);
    }
    return { ok: false, invalid };
  }

  const invalid: string[] = [];
  if (!termsSet || !CONSENT_VERSION_TOKEN.test(input.termsRaw ?? '')) {
    invalid.push(CLIENT_AUTH_TERMS_VERSION_ENV);
  }
  if (!privacySet || !CONSENT_VERSION_TOKEN.test(input.privacyRaw ?? '')) {
    invalid.push(CLIENT_AUTH_PRIVACY_VERSION_ENV);
  }
  if (invalid.length > 0) {
    return { ok: false, invalid };
  }
  return { ok: true, config: { termsVersion: input.termsRaw ?? '', privacyVersion: input.privacyRaw ?? '' } };
}

export function isLocalWebMode(appEnv: string, host: string): boolean {
  return (appEnv === 'development' || appEnv === 'test') && isLoopbackHost(host);
}

export function isProductionOnLoopback(appEnv: string, host: string): boolean {
  return appEnv === 'production' && isLoopbackHost(host);
}

export const CLIENT_AUTH_PHONE_VERIFICATION_MODE_ENV = 'CLIENT_AUTH_PHONE_VERIFICATION_MODE';

export const CLIENT_PHONE_VERIFICATION_MODES = ['REQUIRED', 'DISABLED_TEST'] as const;
export type ClientPhoneVerificationMode = (typeof CLIENT_PHONE_VERIFICATION_MODES)[number];

export type ClientPhoneVerificationModeResult =
  | { readonly ok: true; readonly mode: ClientPhoneVerificationMode }
  | { readonly ok: false; readonly invalid: readonly string[] };

export interface ClientPhoneVerificationModeInput {
  readonly appEnv: string | undefined;
  readonly host: string;
  readonly modeRaw: string | undefined;
}

export function parseClientPhoneVerificationMode(
  input: ClientPhoneVerificationModeInput,
): ClientPhoneVerificationModeResult {
  if (input.modeRaw === undefined || input.modeRaw === 'REQUIRED') {
    return { ok: true, mode: 'REQUIRED' };
  }
  if (input.modeRaw !== 'DISABLED_TEST') {
    return { ok: false, invalid: [CLIENT_AUTH_PHONE_VERIFICATION_MODE_ENV] };
  }
  if (input.appEnv === undefined) {
    return { ok: true, mode: 'REQUIRED' };
  }
  if (!isDisabledTestAllowed(input.appEnv, input.host)) {
    return { ok: false, invalid: [CLIENT_AUTH_PHONE_VERIFICATION_MODE_ENV] };
  }
  return { ok: true, mode: 'DISABLED_TEST' };
}

export function isDisabledTestAllowed(appEnv: string, host: string): boolean {
  return isLocalWebMode(appEnv, host);
}
