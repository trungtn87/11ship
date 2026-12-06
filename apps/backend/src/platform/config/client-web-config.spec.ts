import { describe, expect, it } from '@jest/globals';
import { loadConfig, formatInvalidConfigMessage } from './app-config';
import { CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV, CLIENT_AUTH_WEB_ENABLED_ENV, normalizeWebOrigin, parseClientWeb } from './client-web-config';

const SECRET = 'SECRET_MARKER_WEB_CONFIG_4c1d';
const validEnv = { APP_ENV: 'test', DATABASE_URL: `postgres://ship11_test:${SECRET}@127.0.0.1:5433/ship11_test` };

const ON = { [CLIENT_AUTH_WEB_ENABLED_ENV]: 'true' };
const ORIGINS = 'https://food.example.vn, https://ship.example.vn:8443';

describe('CLIENT_AUTH_WEB_ENABLED (off by default)', () => {
  it('is off when unset or false, and then the origins variable is not read at all', () => {
    expect(parseClientWeb({})).toEqual({ ok: true, config: undefined });
    expect(parseClientWeb({ [CLIENT_AUTH_WEB_ENABLED_ENV]: 'false' })).toEqual({ ok: true, config: undefined });
    // A broken or wildcard list is ignored while the switch is off: it cannot widen anything.
    expect(parseClientWeb({ [CLIENT_AUTH_WEB_ENABLED_ENV]: 'false', [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: '*' })).toEqual({
      ok: true,
      config: undefined,
    });
  });

  it('refuses any value other than true or false, naming only the switch', () => {
    for (const raw of ['', 'yes', 'TRUE', '1', ' true']) {
      expect(parseClientWeb({ [CLIENT_AUTH_WEB_ENABLED_ENV]: raw, [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: ORIGINS })).toEqual({
        ok: false,
        invalid: [CLIENT_AUTH_WEB_ENABLED_ENV],
      });
    }
  });
});

describe('CLIENT_AUTH_WEB_ALLOWED_ORIGINS (required when on)', () => {
  it('accepts a list of https origins, normalized and de-duplicated', () => {
    expect(parseClientWeb({ ...ON, [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: `${ORIGINS}, https://FOOD.example.vn` })).toEqual({
      ok: true,
      config: { allowedOrigins: ['https://food.example.vn', 'https://ship.example.vn:8443'] },
    });
  });

  it('accepts http only for a loopback host, for local development', () => {
    expect(normalizeWebOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(normalizeWebOrigin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(normalizeWebOrigin('http://[::1]:3000')).toBe('http://[::1]:3000');
  });

  it('refuses a missing, empty or blank list, naming only the origins variable', () => {
    for (const raw of [undefined, '', '   ']) {
      expect(parseClientWeb({ ...ON, [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: raw })).toEqual({
        ok: false,
        invalid: [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV],
      });
    }
  });

  it('refuses the wildcard, every non-origin form and http on a remote host', () => {
    const bad = [
      '*',
      'https://*.example.vn',
      'https://food.example.vn/',
      'https://food.example.vn/app',
      'https://food.example.vn?x=1',
      'https://food.example.vn#top',
      'https://user@food.example.vn',
      'https://food.example.vn\\evil',
      'null',
      'food.example.vn',
      'ftp://food.example.vn',
      'http://food.example.vn',
      'http://192.168.1.10:3000',
      'https://food.example.vn,',
      'https://food.example.vn, ,https://ship.example.vn',
      'https://food example.vn',
    ];
    for (const value of bad) {
      expect(normalizeWebOrigin(value)).toBeUndefined();
      expect(parseClientWeb({ ...ON, [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: `https://ok.example.vn,${value}` })).toEqual({
        ok: false,
        invalid: [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV],
      });
    }
  });
});

describe('startup refusal through loadConfig (a broken web configuration never starts the service)', () => {
  it('is absent by default, so the default startup is unchanged', () => {
    const result = loadConfig(validEnv);
    if (!result.ok) throw new Error('expected the configuration to be accepted');
    expect(result.config.clientWeb).toBeUndefined();
  });

  it('carries the normalized origins when the switch and the list are valid', () => {
    const result = loadConfig({ ...validEnv, [CLIENT_AUTH_WEB_ENABLED_ENV]: 'true', [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: 'https://food.example.vn' });
    if (!result.ok) throw new Error('expected the configuration to be accepted');
    expect(result.config.clientWeb).toEqual({ allowedOrigins: ['https://food.example.vn'] });
  });

  it('refuses a switch that is on without an origin list, naming only that variable', () => {
    const result = loadConfig({ ...validEnv, [CLIENT_AUTH_WEB_ENABLED_ENV]: 'true' });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected the configuration to be rejected');
    expect(result.invalid).toEqual([CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]);
    expect(formatInvalidConfigMessage(result.invalid)).not.toContain(SECRET);
  });

  it('refuses a wildcard or plain-http remote origin, naming only that variable and never the value', () => {
    for (const origins of ['*', 'http://food.example.vn']) {
      const result = loadConfig({ ...validEnv, [CLIENT_AUTH_WEB_ENABLED_ENV]: 'true', [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]: origins });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected the configuration to be rejected');
      expect(result.invalid).toEqual([CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]);
      expect(formatInvalidConfigMessage(result.invalid)).not.toContain(origins);
    }
  });
});
