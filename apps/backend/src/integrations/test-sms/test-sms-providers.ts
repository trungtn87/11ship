import { ActivationOtpDelivery, ActivationOtpProvider } from '../../admin/admin-activation/activation-otp-provider';
import { OtpProvider } from '../../accounts/auth/otp-provider';
import { TestSmsInbox } from './test-sms-inbox';

export class TestInboxOtpProvider implements OtpProvider {
  readonly #inbox: TestSmsInbox;

  constructor(inbox: TestSmsInbox) {
    this.#inbox = inbox;
  }

  async sendRegisterOtp(phoneNormalized: string, otp: string): Promise<void> {
    this.#inbox.append({ purpose: 'REGISTER', phoneNormalized, otp });
  }
}

export class TestInboxActivationOtpProvider implements ActivationOtpProvider {
  readonly mode = 'TEST_INBOX' as const;
  readonly #inbox: TestSmsInbox;

  constructor(inbox: TestSmsInbox) {
    this.#inbox = inbox;
  }

  async send(phoneNormalized: string, otp: string): Promise<ActivationOtpDelivery> {
    this.#inbox.append({ purpose: 'ADMIN_ACTIVATION', phoneNormalized, otp });
    return { outcome: 'ACCEPTED' };
  }
}
