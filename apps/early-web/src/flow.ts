import type { AuthClient, AuthResult, OtpIssued, OtpVerified } from '../../client-shared/src/auth/client.js';
import type { ClientApp } from '../../client-shared/src/auth/contract.js';
import { REGISTER_CONSENT } from '../../client-shared/src/consent.js';
import { isCompleteOtp, isValidPassword, isValidPhone, normalizePersonName } from '../../client-shared/src/validation.js';
import type { FailureCode } from '../../client-shared/src/states.js';

export type RegistrationStep = 'phone' | 'role' | 'otp' | 'details' | 'driver-done' | 'shop-question' | 'shop-profile' | 'done';
const reject = (code: FailureCode): AuthResult<never> => ({ kind: 'failure', code, unresolved: false });

export class Registration {
  step: RegistrationStep = 'phone';
  phone = '';
  app: ClientApp = 'FOOD';
  challenge?: OtpIssued;
  private proof?: OtpVerified;

  constructor(private readonly client: (app: ClientApp) => AuthClient) {}

  enterPhone(phone: string): boolean {
    if (this.step !== 'phone' || !isValidPhone(phone)) return false;
    this.phone = phone.trim();
    this.step = 'role';
    return true;
  }

  async send(app: ClientApp): Promise<AuthResult<OtpIssued>> {
    if (this.step !== 'role' && this.step !== 'otp') return reject('BAD_REQUEST');
    if (this.challenge && Date.now() < this.challenge.resendAtMs) return reject('RATE_LIMITED');
    this.app = app;
    const auth = this.client(app);
    if (this.step === 'role') {
      const mode = await auth.registrationConfig();
      if (mode.kind !== 'ok') return mode;
      // WEB always registers with an OTP proof: NOT_REQUIRED (SYSTEM's switch) still goes through the OTP. Only a mode that opens no
      // OTP registration at all (DISABLED_TEST, development only) stops the web here.
      if (mode.value !== 'REQUIRED' && mode.value !== 'NOT_REQUIRED') return reject('REGISTRATION_UNAVAILABLE');
    }
    const result = await auth.requestRegisterOtp({ phone: this.phone });
    if (result.kind === 'ok') {
      this.challenge = result.value;
      this.step = 'otp';
    } else if (result.kind === 'failure' && result.retryAfterSeconds && this.challenge) {
      this.challenge = { ...this.challenge, resendAtMs: Date.now() + result.retryAfterSeconds * 1000 };
    }
    return result;
  }

  async verify(code: string): Promise<AuthResult<OtpVerified>> {
    if (this.step !== 'otp' || !this.challenge || !isCompleteOtp(code)) return reject('OTP_INVALID');
    if (Date.now() >= this.challenge.expiresAtMs) return reject('OTP_EXPIRED');
    const result = await this.client(this.app).verifyRegisterOtp({ verificationId: this.challenge.verificationId, code });
    if (result.kind === 'ok') {
      this.proof = result.value;
      this.step = 'details';
    }
    return result;
  }

  async finish(fullName: string, password: string, consent: boolean) {
    if (this.step !== 'details' || !this.proof || !normalizePersonName(fullName) || !isValidPassword(password) || !consent) return reject('BAD_REQUEST');
    const { termsVersion, privacyVersion } = REGISTER_CONSENT;
    const result = await this.client(this.app).register({
      phone: this.phone, fullName, password, verificationToken: this.proof.verificationToken, consent: { termsVersion, privacyVersion },
    });
    if (result.kind === 'ok') {
      this.proof = undefined;
      this.challenge = undefined;
      this.phone = '';
      this.step = this.app === 'SHIP' ? 'driver-done' : 'shop-question';
    }
    return result;
  }

  chooseShop(now: boolean): void {
    if (this.step === 'shop-question') this.step = now ? 'shop-profile' : 'done';
  }
}
