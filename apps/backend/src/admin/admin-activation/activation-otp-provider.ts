import { ActivationOtpMode } from '../../platform/config/admin-activation-config';

export type OtpDeliveryOutcome = 'ACCEPTED' | 'REJECTED' | 'UNKNOWN' | 'QUEUED';

export interface ActivationOtpDelivery {
  readonly outcome: OtpDeliveryOutcome;
  readonly displayedCode?: string;
}

export interface ActivationOtpContext {
  readonly challengeId: string;
  readonly ttlSeconds: number;
}

export interface ActivationOtpProvider {
  readonly mode: ActivationOtpMode;
  send(phoneNormalized: string, otp: string, context?: ActivationOtpContext): Promise<ActivationOtpDelivery>;
}

export const ACTIVATION_OTP_PROVIDER = Symbol('ACTIVATION_OTP_PROVIDER');
