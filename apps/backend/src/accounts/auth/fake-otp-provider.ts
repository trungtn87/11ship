import { OtpProvider } from './otp-provider';

export interface SentOtp {
  readonly phoneNormalized: string;
  readonly otp: string;
}

export class FakeOtpProvider implements OtpProvider {
  readonly #sent: SentOtp[] = [];
  #failuresLeft = 0;
  #started = 0;
  #barrier: Promise<void> | undefined;

  async sendRegisterOtp(phoneNormalized: string, otp: string): Promise<void> {
    this.#started += 1;
    if (this.#barrier !== undefined) {
      await this.#barrier;
    }
    if (this.#failuresLeft > 0) {
      this.#failuresLeft -= 1;
      throw new Error('fake provider failure');
    }
    this.#sent.push({ phoneNormalized, otp });
  }

  failNext(count = 1): void {
    this.#failuresLeft = count;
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
  }
}
