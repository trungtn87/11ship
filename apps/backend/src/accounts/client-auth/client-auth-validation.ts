import { BadRequestException } from '@nestjs/common';
import {
  DeviceInfo,
  exactObject,
  isWellFormed,
  parseDevice,
  parseNewPassword,
  parsePassword,
} from '../auth/auth-validation';
import { CONSENT_VERSION_PATTERN } from '../auth/auth-constants';
import { requireNormalizedPhone } from '../auth/phone';
import { ClientApp, ClientPlatform, CLIENT_APPS, CLIENT_PLATFORMS } from './client-auth-constants';
import { isPublicContext, PublicContext } from './client-context';

export const FULL_NAME_MIN_LENGTH = 1;
export const FULL_NAME_MAX_LENGTH = 120;

const VERIFICATION_TOKEN_MAX_LENGTH = 256;

export interface ClientDevice extends DeviceInfo {
  readonly platform: ClientPlatform;
  readonly app: ClientApp;
}

export interface ClientConsentInput {
  readonly termsVersion: string;
  readonly privacyVersion: string;
}

export interface ClientRegisterInput {
  readonly phoneNormalized: string;
  readonly password: string;
  readonly verificationToken: string;
  readonly device: ClientDevice;
  readonly fullName: string;
  readonly consent: ClientConsentInput;
}

export interface ClientUnverifiedRegisterInput {
  readonly phoneNormalized: string;
  readonly password: string;
  readonly device: ClientDevice;
  readonly fullName: string;
  readonly consent: ClientConsentInput;
}

function reject(): never {
  throw new BadRequestException();
}

const WHITE_SPACE_RUN = /\p{White_Space}+/gu;
const LEADING_SPACE = /^ /;
const TRAILING_SPACE = / $/;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

export function normalizeFullName(value: unknown): string {
  if (typeof value !== 'string' || !isWellFormed(value)) {
    return reject();
  }
  const normalized = value
    .normalize('NFC')
    .replace(WHITE_SPACE_RUN, ' ')
    .replace(LEADING_SPACE, '')
    .replace(TRAILING_SPACE, '');
  if (CONTROL_OR_FORMAT.test(normalized)) {
    return reject();
  }
  const length = [...normalized].length;
  if (length < FULL_NAME_MIN_LENGTH || length > FULL_NAME_MAX_LENGTH) {
    return reject();
  }
  return normalized;
}

function parseClientDevice(value: unknown): ClientDevice {
  const device = parseDevice(value);
  if (!(CLIENT_PLATFORMS as readonly string[]).includes(device.platform)) {
    return reject();
  }
  if (!(CLIENT_APPS as readonly string[]).includes(device.app)) {
    return reject();
  }
  return { deviceId: device.deviceId, platform: device.platform as ClientPlatform, app: device.app as ClientApp };
}

function parseConsent(value: unknown): ClientConsentInput {
  const consent = exactObject(value, ['terms_version', 'privacy_version']);
  const { terms_version: termsVersion, privacy_version: privacyVersion } = consent;
  if (
    typeof termsVersion !== 'string' ||
    !CONSENT_VERSION_PATTERN.test(termsVersion) ||
    typeof privacyVersion !== 'string' ||
    !CONSENT_VERSION_PATTERN.test(privacyVersion)
  ) {
    return reject();
  }
  return { termsVersion, privacyVersion };
}

export function parseClientRegisterBody(body: unknown): ClientRegisterInput {
  const parsed = exactObject(body, ['phone', 'password', 'verification_token', 'device', 'full_name', 'consent']);
  if (typeof parsed.verification_token !== 'string' || parsed.verification_token.length > VERIFICATION_TOKEN_MAX_LENGTH) {
    return reject();
  }
  const phoneNormalized = requireNormalizedPhone(parsed.phone);
  return {
    phoneNormalized,
    password: parseNewPassword(parsed.password, phoneNormalized),
    verificationToken: parsed.verification_token,
    device: parseClientDevice(parsed.device),
    fullName: normalizeFullName(parsed.full_name),
    consent: parseConsent(parsed.consent),
  };
}

export function parseClientUnverifiedRegisterBody(body: unknown): ClientUnverifiedRegisterInput {
  const parsed = exactObject(body, ['phone', 'password', 'device', 'full_name', 'consent']);
  const phoneNormalized = requireNormalizedPhone(parsed.phone);
  return {
    phoneNormalized,
    password: parseNewPassword(parsed.password, phoneNormalized),
    device: parseClientDevice(parsed.device),
    fullName: normalizeFullName(parsed.full_name),
    consent: parseConsent(parsed.consent),
  };
}

export interface ClientLoginInput {
  readonly phoneNormalized: string;
  readonly password: string;
  readonly device: ClientDevice;
}

export function parseClientLoginBody(body: unknown): ClientLoginInput {
  const parsed = exactObject(body, ['phone', 'password', 'device']);
  if (typeof parsed.password !== 'string' || !isWellFormed(parsed.password) || parsed.password.length > 1024) {
    return reject();
  }
  return {
    phoneNormalized: requireNormalizedPhone(parsed.phone),
    password: parsed.password,
    device: parseClientDevice(parsed.device),
  };
}

export interface ClientContextInput {
  readonly context: PublicContext;
}

export function parseClientContextBody(body: unknown): ClientContextInput {
  const parsed = exactObject(body, ['context']);
  if (!isPublicContext(parsed.context)) {
    return reject();
  }
  return { context: parsed.context };
}

export function parseClientLogoutBody(body: unknown): void {
  exactObject(body, []);
}

export interface ClientPasswordInput {
  readonly currentPassword: string;
  readonly newPassword: string;
}

export function parseClientPasswordBody(body: unknown): ClientPasswordInput {
  const parsed = exactObject(body, ['current_password', 'new_password']);
  if (typeof parsed.current_password !== 'string' || !isWellFormed(parsed.current_password) || parsed.current_password.length > 1024) return reject();
  return { currentPassword: parsed.current_password, newPassword: parsePassword(parsed.new_password) };
}
