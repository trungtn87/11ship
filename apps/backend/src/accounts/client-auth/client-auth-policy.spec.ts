import { describe, expect, it } from '@jest/globals';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { isNativeSession } from '../client-device/client-device-constants';
import { AppConfig } from '../../platform/config/app-config';
import { CLIENT_PLATFORMS, isClientPlatform, isPasswordMobilePlatform } from './client-auth-constants';
import {
  assertConsentSupported,
  assertDeviceAllowed,
  assertPlatformAllowed,
  ClientAuthSettings,
  clientAuthSettingsFrom,
  webRequiresProof,
} from './client-auth-policy';

const PAIR = { termsVersion: 'test-terms-20261011-v1', privacyVersion: 'test-privacy-20261011-v1' };
const LEGACY = { termsVersion: 'terms-20261014-v1', privacyVersion: 'privacy-20261017-v1' };
const OFFICIAL = { termsVersion: 'terms-20261114-v3', privacyVersion: 'privacy-20261114-v3' };
// Mixed pairs: each half is published, but the two halves come from different releases.
const CROSS_OFFICIAL_TERMS = { termsVersion: OFFICIAL.termsVersion, privacyVersion: LEGACY.privacyVersion };
const CROSS_LEGACY_TERMS = { termsVersion: LEGACY.termsVersion, privacyVersion: OFFICIAL.privacyVersion };
const web = { deviceId: 'd-1', platform: 'WEB', app: 'FOOD' } as const;

describe('webRequiresProof (WEB production only; LOCAL_WEB unchanged)', () => {
  const settings = (localWeb: boolean, webEnabled: boolean | undefined): ClientAuthSettings => ({
    consent: undefined,
    localWeb,
    webEnabled,
    phoneVerificationMode: 'REQUIRED',
  });

  it('WEB production (switch on, not LOCAL_WEB) needs its proof', () => {
    expect(webRequiresProof(settings(false, true))).toBe(true);
  });

  it('LOCAL_WEB keeps the previous behaviour, switch on or not', () => {
    expect(webRequiresProof(settings(true, true))).toBe(false);
    expect(webRequiresProof(settings(true, undefined))).toBe(false);
  });

  it('switch off or absent: no requirement', () => {
    expect(webRequiresProof(settings(false, false))).toBe(false);
    expect(webRequiresProof(settings(false, undefined))).toBe(false);
  });
});
const android = { deviceId: 'd-2', platform: 'ANDROID', app: 'SHIP' } as const;

const settingsWith = (consent: ClientAuthSettings['consent'], localWeb = false): ClientAuthSettings => ({
  consent,
  phoneVerificationMode: 'REQUIRED',
  localWeb,
});

describe('assertDeviceAllowed', () => {
  it('accepts WEB only in LOCAL_WEB mode', () => {
    expect(() => assertDeviceAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb: true }, web)).not.toThrow();
    expect(() => assertDeviceAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb: false }, web)).toThrow(AppError);
    try {
      assertDeviceAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb: false }, web);
    } catch (error) {
      expect((error as AppError).code).toBe('DEVICE_PROOF_REQUIRED');
    }
  });

  it('accepts Android password authentication without a hardware verifier', () => {
    for (const localWeb of [true, false]) {
      expect(() => assertDeviceAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb }, android)).not.toThrow();
    }
  });
});

describe('assertPlatformAllowed (the platform recorded on a session)', () => {
  it('serves WEB only locally and allows Android without hardware trust', () => {
    expect(() => assertPlatformAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb: true }, 'WEB')).not.toThrow();
    expect(() => assertPlatformAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb: false }, 'WEB')).toThrow(AppError);
    for (const localWeb of [true, false]) {
      expect(() => assertPlatformAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb }, 'ANDROID')).not.toThrow();
      expect(() => assertPlatformAllowed({ consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb }, 'IOS')).not.toThrow();
    }
  });
  it('knows IOS as a password phone platform that never takes the native branches', () => {
    expect(CLIENT_PLATFORMS).toContain('IOS');
    expect(isClientPlatform('IOS')).toBe(true);
    expect(isPasswordMobilePlatform('IOS')).toBe(true);
    expect(isPasswordMobilePlatform('ANDROID')).toBe(true);
    expect(isPasswordMobilePlatform('WEB')).toBe(false);
    expect(isPasswordMobilePlatform(undefined)).toBe(false);
    expect(isNativeSession('IOS', 'FOOD')).toBe(false);
    expect(isNativeSession('IOS', 'SHIP')).toBe(false);
  });
});

describe('assertConsentSupported: only the two published pairs are ever accepted', () => {
  it('returns the configured pair on an exact match when it is a published pair', () => {
    for (const published of [LEGACY, OFFICIAL]) {
      expect(assertConsentSupported(settingsWith(published), published)).toEqual(published);
    }
  });

  it('refuses any mismatch (swapped, partial, other version) against a published configuration', () => {
    const settings = settingsWith(OFFICIAL);
    for (const consent of [
      { termsVersion: OFFICIAL.privacyVersion, privacyVersion: OFFICIAL.termsVersion },
      { termsVersion: OFFICIAL.termsVersion, privacyVersion: 'x' },
      { termsVersion: 'x', privacyVersion: OFFICIAL.privacyVersion },
    ]) {
      expect(() => assertConsentSupported(settings, consent)).toThrow(AppError);
    }
  });

  it('fails closed when no pair is configured', () => {
    expect(() => assertConsentSupported(settingsWith(undefined), OFFICIAL)).toThrow(TechnicalError);
  });

  // Regression: the exact-match branch used to return before the allowlist was checked, so an arbitrary or mixed pair in the
  // environment was accepted whenever the request repeated the same values, and user_consents stored that pair.
  it('a configured pair that is not published closes the endpoint, even when the request repeats it', () => {
    for (const configured of [PAIR, CROSS_OFFICIAL_TERMS, CROSS_LEGACY_TERMS]) {
      expect(() => assertConsentSupported(settingsWith(configured), configured)).toThrow(TechnicalError);
    }
  });

  it('an arbitrary configured pair opens no version, not even the published ones', () => {
    for (const consent of [PAIR, LEGACY, OFFICIAL]) {
      expect(() => assertConsentSupported(settingsWith(PAIR, true), consent)).toThrow(TechnicalError);
    }
  });
});

describe('approved consent version transition', () => {
  for (const configured of [LEGACY, OFFICIAL]) {
    it(`accepts either published pair while the server is configured with ${configured.termsVersion}`, () => {
      const settings = settingsWith(configured);
      expect(assertConsentSupported(settings, OFFICIAL)).toEqual(OFFICIAL);
      expect(assertConsentSupported(settings, LEGACY)).toEqual(LEGACY);
    });

    it(`refuses a mixed pair (cross-released halves) while configured with ${configured.termsVersion}`, () => {
      const settings = settingsWith(configured);
      for (const mixed of [CROSS_OFFICIAL_TERMS, CROSS_LEGACY_TERMS]) {
        let code: string | undefined;
        try {
          assertConsentSupported(settings, mixed);
        } catch (error) {
          code = (error as AppError).code;
        }
        expect(code).toBe('CONSENT_VERSION_UNSUPPORTED');
      }
    });
  }

  it('refuses a mixed pair even when the environment itself is configured with it', () => {
    for (const mixed of [CROSS_OFFICIAL_TERMS, CROSS_LEGACY_TERMS]) {
      expect(() => assertConsentSupported(settingsWith(mixed), mixed)).toThrow(TechnicalError);
      expect(() => assertConsentSupported(settingsWith(mixed), OFFICIAL)).toThrow(TechnicalError);
    }
  });
});

describe('clientAuthSettingsFrom (the phone verification mode comes from the validated startup configuration only)', () => {
  const base = { appEnv: 'test', host: '127.0.0.1' } as unknown as AppConfig;

  it('is REQUIRED when the configuration carries no mode', () => {
    expect(clientAuthSettingsFrom(base).phoneVerificationMode).toBe('REQUIRED');
  });

  it('is DISABLED_TEST only when the configuration says so', () => {
    expect(clientAuthSettingsFrom({ ...base, clientPhoneVerificationMode: 'DISABLED_TEST' }).phoneVerificationMode).toBe('DISABLED_TEST');
  });

  it('keeps the LOCAL_WEB device gate independent of the mode (no proof of phone is not a proof of device)', () => {
    const settings = clientAuthSettingsFrom({ ...base, clientPhoneVerificationMode: 'DISABLED_TEST' });
    expect(() => assertDeviceAllowed(settings, web)).not.toThrow();
    expect(() => assertDeviceAllowed(settings, android)).not.toThrow();
    const remote = clientAuthSettingsFrom({ ...base, host: '0.0.0.0', clientPhoneVerificationMode: 'DISABLED_TEST' });
    expect(() => assertDeviceAllowed(remote, web)).toThrow(AppError);
  });
});

describe('WEB switch (CLIENT_AUTH_WEB_ENABLED, Owner exception): WEB on the IOS password contract', () => {
  const remote = { consent: PAIR, phoneVerificationMode: 'REQUIRED', localWeb: false } as const;

  // Regression: outside LOCAL_WEB, WEB was refused with DEVICE_PROOF_REQUIRED and nothing else. That stays true while the switch is off.
  it('still refuses WEB outside LOCAL_WEB while the switch is off or absent', () => {
    for (const settings of [remote, { ...remote, webEnabled: false }] as const) {
      expect(() => assertPlatformAllowed(settings, 'WEB')).toThrow(AppError);
      expect(() => assertDeviceAllowed(settings, web)).toThrow(AppError);
      try {
        assertPlatformAllowed(settings, 'WEB');
      } catch (error) {
        expect((error as AppError).code).toBe('DEVICE_PROOF_REQUIRED');
      }
    }
  });

  it('serves WEB when the switch is on, whatever the APP_ENV and bind (the switch is the only input)', () => {
    expect(() => assertPlatformAllowed({ ...remote, webEnabled: true }, 'WEB')).not.toThrow();
    expect(() => assertDeviceAllowed({ ...remote, webEnabled: true }, web)).not.toThrow();
  });

  it('does not change ANDROID, IOS or the LOCAL_WEB rule', () => {
    for (const settings of [remote, { ...remote, webEnabled: true }, { ...remote, localWeb: true }] as const) {
      expect(() => assertPlatformAllowed(settings, 'ANDROID')).not.toThrow();
      expect(() => assertPlatformAllowed(settings, 'IOS')).not.toThrow();
    }
    expect(() => assertPlatformAllowed({ ...remote, localWeb: true }, 'WEB')).not.toThrow();
  });

  it('takes the switch from the validated configuration only, and leaves localWeb alone', () => {
    const base = { appEnv: 'production', host: '127.0.0.1' } as unknown as AppConfig;
    expect(clientAuthSettingsFrom(base).webEnabled).toBe(false);
    const on = clientAuthSettingsFrom({ ...base, clientWeb: { allowedOrigins: ['https://food.example.vn'] } });
    expect(on.webEnabled).toBe(true);
    expect(on.localWeb).toBe(false);
  });
});
