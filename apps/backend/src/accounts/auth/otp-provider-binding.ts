import { AppEnvironment } from '../../platform/config/app-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { FakeOtpProvider } from './fake-otp-provider';
import { OtpProvider } from './otp-provider';

export const SMS_GATEWAY_BINDING = Object.freeze({ kind: 'SMS_GATEWAY' as const });
export type SmsGatewayBinding = typeof SMS_GATEWAY_BINDING;

export function isSmsGatewayBinding(value: unknown): value is SmsGatewayBinding {
  return value === SMS_GATEWAY_BINDING;
}

export interface OtpBindingOptions {
  readonly smsGatewayEnabled?: boolean;
  readonly testInboxProvider?: OtpProvider;
}

export function bindOtpProvider(appEnv: AppEnvironment, options?: OtpBindingOptions & { readonly smsGatewayEnabled?: false }): OtpProvider;
export function bindOtpProvider(appEnv: AppEnvironment, options: OtpBindingOptions): OtpProvider | SmsGatewayBinding;
export function bindOtpProvider(appEnv: AppEnvironment, options: OtpBindingOptions = {}): OtpProvider | SmsGatewayBinding {
  if (options.smsGatewayEnabled === true) {
    if (options.testInboxProvider !== undefined) {
      throw new StartupConfigError(['OTP_PROVIDER']);
    }
    return SMS_GATEWAY_BINDING;
  }
  if (appEnv === 'development' || appEnv === 'test') {
    return options.testInboxProvider ?? new FakeOtpProvider();
  }
  if (options.testInboxProvider !== undefined) {
    throw new StartupConfigError(['OTP_PROVIDER']);
  }
  throw new StartupConfigError(['OTP_PROVIDER']);
}
