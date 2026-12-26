import { describe, expect, it } from '@jest/globals';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { FakeZaloIdentityPort } from './fake-zalo-identity-port';
import { ZaloGraphIdentityPort } from './zalo-graph-identity-port';
import { UnconfiguredZaloIdentityPort } from './zalo-identity-port';
import { selectZaloIdentityPort } from './zalo-identity-provider';

describe('selectZaloIdentityPort', () => {
  it('gives the unconfigured port when nothing is set, in every environment', () => {
    for (const env of ['development', 'test', 'staging', 'production'] as const) {
      expect(selectZaloIdentityPort(env, undefined)).toBeInstanceOf(UnconfiguredZaloIdentityPort);
      expect(selectZaloIdentityPort(env, '  ')).toBeInstanceOf(UnconfiguredZaloIdentityPort);
    }
  });

  it('allows the fake adapter only in development and test', () => {
    expect(selectZaloIdentityPort('development', 'fake')).toBeInstanceOf(FakeZaloIdentityPort);
    expect(selectZaloIdentityPort('test', 'fake')).toBeInstanceOf(FakeZaloIdentityPort);
    expect(() => selectZaloIdentityPort('production', 'fake')).toThrow(StartupConfigError);
    expect(() => selectZaloIdentityPort('staging', 'fake')).toThrow(StartupConfigError);
  });

  it('the real adapter is allowed in every environment but needs ZALO_APP_SECRET_KEY, and the error names only the variable', () => {
    for (const env of ['development', 'test', 'staging', 'production'] as const) {
      expect(selectZaloIdentityPort(env, 'zalo', 'a-secret')).toBeInstanceOf(ZaloGraphIdentityPort);
      for (const missing of [undefined, '', '   ']) {
        try {
          selectZaloIdentityPort(env, 'zalo', missing);
          throw new Error('should have thrown');
        } catch (error) {
          expect(error).toBeInstanceOf(StartupConfigError);
          expect(JSON.stringify(error)).not.toContain('a-secret');
          expect((error as StartupConfigError).message).toContain('ZALO_APP_SECRET_KEY');
        }
      }
    }
  });

  it('refuses an unknown adapter name', () => {
    expect(() => selectZaloIdentityPort('development', 'real')).toThrow(StartupConfigError);
  });

  it('the unconfigured port always fails with ZALO_NOT_CONFIGURED', async () => {
    const port = new UnconfiguredZaloIdentityPort();
    await expect(port.resolveId()).rejects.toMatchObject({ code: 'ZALO_NOT_CONFIGURED' });
    await expect(port.resolvePhone()).rejects.toMatchObject({ code: 'ZALO_NOT_CONFIGURED' });
  });
});

describe('FakeZaloIdentityPort', () => {
  const port = new FakeZaloIdentityPort();

  it('reads the id and a normalized phone from fake tokens', async () => {
    await expect(port.resolveId({ accessToken: 'fake:abc_1' })).resolves.toBe('abc_1');
    await expect(port.resolvePhone({ accessToken: 'fake:abc_1', phoneToken: 'fake:0912345678' })).resolves.toBe('+84912345678');
  });

  it.each(['', 'abc', 'fake:', 'fake:a b'])('rejects the access token %j', async (accessToken) => {
    await expect(port.resolveId({ accessToken })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
  });

  it.each(['fake:123', '0912345678', 'fake:00000000000'])('rejects the phone token %j', async (phoneToken) => {
    await expect(port.resolvePhone({ accessToken: 'fake:abc', phoneToken })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
  });
});
