import { describe, expect, it } from '@jest/globals';
import { FakeOtpProvider } from '../../accounts/auth/fake-otp-provider';
import { bindOtpProvider, isSmsGatewayBinding, SMS_GATEWAY_BINDING } from '../../accounts/auth/otp-provider-binding';
import { StartupConfigError } from '../../platform/config/startup-config-error';

describe('bindOtpProvider with the SMS gateway (issue #102)', () => {
  it('selects the real gateway adapter in every environment when it was configured, never a fake', () => {
    for (const env of ['development', 'test', 'staging', 'production'] as const) {
      const bound = bindOtpProvider(env, { smsGatewayEnabled: true });
      expect(isSmsGatewayBinding(bound)).toBe(true);
      expect(bound).toBe(SMS_GATEWAY_BINDING);
    }
  });

  it('does not change the default: without the gateway development/test keep the fake and staging/production stay closed', () => {
    expect(bindOtpProvider('test')).toBeInstanceOf(FakeOtpProvider);
    expect(bindOtpProvider('development', { smsGatewayEnabled: false })).toBeInstanceOf(FakeOtpProvider);
    for (const env of ['staging', 'production'] as const) {
      expect(() => bindOtpProvider(env)).toThrow(StartupConfigError);
      expect(() => bindOtpProvider(env, { smsGatewayEnabled: false })).toThrow(StartupConfigError);
    }
  });

  it('cannot be combined with the test inbox', () => {
    expect(() => bindOtpProvider('development', { smsGatewayEnabled: true, testInboxProvider: new FakeOtpProvider() })).toThrow(StartupConfigError);
  });
});
