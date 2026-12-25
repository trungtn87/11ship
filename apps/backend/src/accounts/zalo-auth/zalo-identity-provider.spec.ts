import { describe, expect, it } from '@jest/globals';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { FakeZaloIdentityPort } from './fake-zalo-identity-port';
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

  it('refuses an unknown adapter name', () => {
    expect(() => selectZaloIdentityPort('development', 'real')).toThrow(StartupConfigError);
  });

  it('the unconfigured port always fails with ZALO_NOT_CONFIGURED', async () => {
    await expect(new UnconfiguredZaloIdentityPort().resolve()).rejects.toMatchObject({ code: 'ZALO_NOT_CONFIGURED' });
  });
});

describe('FakeZaloIdentityPort', () => {
  const port = new FakeZaloIdentityPort();

  it('reads the id and a normalized phone from fake tokens', async () => {
    await expect(port.resolve({ accessToken: 'fake:abc_1', phoneToken: 'fake:0912345678' })).resolves.toEqual({ zaloId: 'abc_1', phoneNormalized: '+84912345678' });
  });

  it.each([
    ['', 'fake:0912345678'],
    ['abc', 'fake:0912345678'],
    ['fake:', 'fake:0912345678'],
    ['fake:a b', 'fake:0912345678'],
    ['fake:abc', 'fake:123'],
    ['fake:abc', '0912345678'],
    ['fake:abc', 'fake:00000000000'],
  ])('rejects %j / %j', async (accessToken, phoneToken) => {
    await expect(port.resolve({ accessToken, phoneToken })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
  });
});
