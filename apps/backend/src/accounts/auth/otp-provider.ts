
export interface OtpDelivery {
  readonly verificationId: string;
  readonly purpose: 'REGISTER' | 'RESET_PASSWORD';
  readonly ttlSeconds: number;
}

export interface OtpQueuedReceipt {
  readonly queued: true;
}

export type OtpQuotaLane = 'REGISTER' | 'ACCOUNT';

export interface OtpReadiness {
  readonly deliverable: boolean;
}

export interface OtpProvider {
  sendRegisterOtp(phoneNormalized: string, otp: string, delivery?: OtpDelivery): Promise<void | OtpQueuedReceipt>;

  sendResetOtp?(phoneNormalized: string, otp: string, delivery: OtpDelivery): Promise<void | OtpQueuedReceipt>;

  assertReady?(phoneNormalized: string, lane: OtpQuotaLane): Promise<OtpReadiness>;
}

export const OTP_PROVIDER = Symbol('OTP_PROVIDER');

export function isQueuedReceipt(value: unknown): value is OtpQueuedReceipt {
  return typeof value === 'object' && value !== null && (value as { queued?: unknown }).queued === true;
}
