import { BadRequestException } from '@nestjs/common';
import { CONSENT_VERSION_PATTERN } from '../auth/auth-constants';
import { isWellFormed } from '../auth/auth-validation';
import { ClientConsentInput, normalizeFullName } from '../client-auth/client-auth-validation';

const TOKEN_MAX_LENGTH = 2048;
const DEVICE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const KEYS = ['access_token', 'phone_token', 'device_id', 'link_password', 'consent', 'full_name'] as const;

export interface ZaloLoginInput {
  readonly accessToken: string;
  readonly phoneToken: string;
  readonly deviceId: string;
  readonly linkPassword: string | undefined;
  readonly consent: ClientConsentInput | undefined;
  readonly fullName: string | undefined;
}

function reject(): never {
  throw new BadRequestException();
}

function token(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > TOKEN_MAX_LENGTH || !isWellFormed(value)) {
    return reject();
  }
  return value;
}

function consentOf(value: unknown): ClientConsentInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return reject();
  }
  const keys = Object.keys(value);
  const { terms_version: terms, privacy_version: privacy } = value as Record<string, unknown>;
  if (
    keys.length !== 2 ||
    typeof terms !== 'string' ||
    !CONSENT_VERSION_PATTERN.test(terms) ||
    typeof privacy !== 'string' ||
    !CONSENT_VERSION_PATTERN.test(privacy)
  ) {
    return reject();
  }
  return { termsVersion: terms, privacyVersion: privacy };
}

export function parseZaloLoginBody(body: unknown): ZaloLoginInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return reject();
  }
  const parsed = body as Record<string, unknown>;
  if (!Object.keys(parsed).every((key) => (KEYS as readonly string[]).includes(key))) {
    return reject();
  }
  const deviceId = parsed.device_id;
  if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) {
    return reject();
  }
  const password = parsed.link_password;
  if (password !== undefined && (typeof password !== 'string' || !isWellFormed(password) || password.length === 0 || password.length > 1024)) {
    return reject();
  }
  return {
    accessToken: token(parsed.access_token),
    phoneToken: token(parsed.phone_token),
    deviceId,
    linkPassword: password,
    consent: parsed.consent === undefined ? undefined : consentOf(parsed.consent),
    fullName: parsed.full_name === undefined ? undefined : normalizeFullName(parsed.full_name),
  };
}
