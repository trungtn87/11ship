import { AdminActivationConfig } from '../../platform/config/admin-activation-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { ActivationOtpDelivery, ActivationOtpProvider } from './activation-otp-provider';

export interface SentActivationOtp {
  readonly phoneNormalized: string;
  readonly otp: string;
}

export class FakeActivationOtpProvider implements ActivationOtpProvider {
  readonly mode = 'FAKE' as const;
  readonly #sent: SentActivationOtp[] = [];
  readonly #script: ('REJECTED' | 'UNKNOWN' | 'THROW')[] = [];
  #started = 0;
  #barrier: Promise<void> | undefined;

  async send(phoneNormalized: string, otp: string): Promise<ActivationOtpDelivery> {
    this.#started += 1;
    if (this.#barrier !== undefined) {
      await this.#barrier;
    }
    const next = this.#script.shift();
    if (next === 'THROW') {
      throw new Error('fake provider failure');
    }
    if (next === 'REJECTED') {
      return { outcome: 'REJECTED' };
    }
    this.#sent.push({ phoneNormalized, otp });
    return { outcome: next === 'UNKNOWN' ? 'UNKNOWN' : 'ACCEPTED' };
  }

  script(...outcomes: ('REJECTED' | 'UNKNOWN' | 'THROW')[]): void {
    this.#script.push(...outcomes);
  }

  holdSends(): () => void {
    let release!: () => void;
    this.#barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.#barrier = undefined;
      release();
    };
  }

  sendStarted(): number {
    return this.#started;
  }

  sentCount(): number {
    return this.#sent.length;
  }

  lastOtpFor(phoneNormalized: string): string | undefined {
    for (let index = this.#sent.length - 1; index >= 0; index -= 1) {
      const entry = this.#sent[index];
      if (entry !== undefined && entry.phoneNormalized === phoneNormalized) {
        return entry.otp;
      }
    }
    return undefined;
  }

  clear(): void {
    this.#sent.length = 0;
    this.#script.length = 0;
    this.#started = 0;
  }
}

export class TestDisplayActivationOtpProvider implements ActivationOtpProvider {
  readonly mode = 'TEST_DISPLAY' as const;

  send(_phoneNormalized: string, otp: string): Promise<ActivationOtpDelivery> {
    return Promise.resolve({ outcome: 'ACCEPTED', displayedCode: otp });
  }
}

export const ACTIVATION_SMS_GATEWAY_BINDING = Object.freeze({ kind: 'SMS_GATEWAY' as const });
export type ActivationSmsGatewayBinding = typeof ACTIVATION_SMS_GATEWAY_BINDING;

export function isActivationSmsGatewayBinding(value: unknown): value is ActivationSmsGatewayBinding {
  return value === ACTIVATION_SMS_GATEWAY_BINDING;
}

export function bindActivationOtpProvider(
  config: AdminActivationConfig,
  options?: { readonly testInboxProvider?: ActivationOtpProvider; readonly smsGatewayEnabled?: false },
): ActivationOtpProvider;
export function bindActivationOtpProvider(
  config: AdminActivationConfig,
  options: { readonly testInboxProvider?: ActivationOtpProvider; readonly smsGatewayEnabled?: boolean },
): ActivationOtpProvider | ActivationSmsGatewayBinding;
export function bindActivationOtpProvider(
  config: AdminActivationConfig,
  options: { readonly testInboxProvider?: ActivationOtpProvider; readonly smsGatewayEnabled?: boolean } = {},
): ActivationOtpProvider | ActivationSmsGatewayBinding {
  if (config.otpMode === 'SMS') {
    if (options.smsGatewayEnabled !== true || options.testInboxProvider !== undefined) {
      throw new StartupConfigError(['ADMIN_ACTIVATION_OTP_MODE']);
    }
    return ACTIVATION_SMS_GATEWAY_BINDING;
  }
  if (config.otpMode === 'FAKE') {
    return new FakeActivationOtpProvider();
  }
  if (config.otpMode === 'TEST_DISPLAY') {
    return new TestDisplayActivationOtpProvider();
  }
  if (config.otpMode === 'TEST_INBOX' && options.testInboxProvider !== undefined) {
    return options.testInboxProvider;
  }
  throw new StartupConfigError(['ADMIN_ACTIVATION_OTP_MODE']);
}
