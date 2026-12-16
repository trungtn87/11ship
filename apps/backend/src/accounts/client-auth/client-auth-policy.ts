import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { AppConfig } from '../../platform/config/app-config';
import { ClientAuthConfig, ClientPhoneVerificationMode, isLocalWebMode } from '../../platform/config/client-auth-config';
import { ClientPlatform } from './client-auth-constants';
import { ClientConsentInput, ClientDevice } from './client-auth-validation';
import { TERMS_PAGE_VERSION } from '../../platform/legal/terms-page';
import { PRIVACY_PAGE_VERSION } from '../../platform/legal/privacy-page';

export const CLIENT_AUTH_SETTINGS = Symbol('CLIENT_AUTH_SETTINGS');

export interface ClientAuthSettings {
  readonly consent: ClientAuthConfig | undefined;
  readonly localWeb: boolean;
  readonly webEnabled?: boolean;
  readonly phoneVerificationMode: ClientPhoneVerificationMode;
  readonly androidEnabled?: boolean;
}

export function clientAuthSettingsFrom(config: AppConfig, deviceTrust?: unknown): ClientAuthSettings {
  return {
    consent: config.clientAuth,
    localWeb: isLocalWebMode(config.appEnv, config.host),
    webEnabled: config.clientWeb !== undefined,
    phoneVerificationMode: config.clientPhoneVerificationMode ?? 'REQUIRED',
    androidEnabled: deviceTrust !== undefined,
  };
}

export function assertDeviceAllowed(settings: ClientAuthSettings, device: ClientDevice): void {
  assertPlatformAllowed(settings, device.platform);
}

export function assertPlatformAllowed(settings: ClientAuthSettings, platform: ClientPlatform): void {
  if (platform === 'ANDROID' || platform === 'IOS') {
    return;
  }
  if (platform === 'WEB' && (settings.localWeb || settings.webEnabled === true)) {
    return;
  }
  throw new AppError('DEVICE_PROOF_REQUIRED');
}

export function webRequiresProof(settings: ClientAuthSettings): boolean {
  return settings.webEnabled === true && !settings.localWeb;
}

const LEGACY_TERMS_VERSION = 'terms-20261014-v1';
const LEGACY_PRIVACY_VERSION = 'privacy-20261017-v1';

function equalsPair(a: ClientAuthConfig, b: ClientAuthConfig): boolean {
  return a.termsVersion === b.termsVersion && a.privacyVersion === b.privacyVersion;
}

const LEGACY_PAIR: ClientAuthConfig = { termsVersion: LEGACY_TERMS_VERSION, privacyVersion: LEGACY_PRIVACY_VERSION };
const PREVIOUS_PAIR: ClientAuthConfig = { termsVersion: 'terms-20261114-v3', privacyVersion: 'privacy-20261114-v3' };
const OFFICIAL_PAIR: ClientAuthConfig = { termsVersion: TERMS_PAGE_VERSION, privacyVersion: PRIVACY_PAGE_VERSION };

export function assertConsentSupported(settings: ClientAuthSettings, consent: ClientConsentInput): ClientAuthConfig {
  const configured = settings.consent;
  if (configured === undefined) {
    throw new TechnicalError('unavailable', 'No consent pair is configured for the client registration');
  }
  if (!isPublishedPair(configured)) {
    throw new TechnicalError('unavailable', 'The configured consent pair is not a published pair; the client registration is closed');
  }
  if (!isPublishedPair(consent)) {
    throw new AppError('CONSENT_VERSION_UNSUPPORTED');
  }
  return { termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion };
}

function isPublishedPair(pair: ClientAuthConfig): boolean {
  return equalsPair(pair, LEGACY_PAIR) || equalsPair(pair, PREVIOUS_PAIR) || equalsPair(pair, OFFICIAL_PAIR);
}
