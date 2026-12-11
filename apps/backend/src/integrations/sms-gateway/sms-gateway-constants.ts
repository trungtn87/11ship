
export type SmsPurpose = 'REGISTER' | 'RESET_PASSWORD' | 'ADMIN_ACTIVATION';

export type SmsQuotaLane = 'REGISTER' | 'ACCOUNT';

export const SMS_REGISTER_QUOTA_WARN_RATIO = 0.8;

export type SmsJobStatus = 'QUEUED' | 'CLAIMED' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'EXPIRED';

export const SMS_MIN_REMAINING_SECONDS = 20;

export const SMS_ENQUEUE_LOCK_DOMAIN = '11ship.sms-gateway.enqueue.v1';

export const SMS_ACK_RESULTS = ['SENT', 'FAILED', 'UNKNOWN', 'DELIVERED'] as const;
export type SmsAckResult = (typeof SMS_ACK_RESULTS)[number];

export const SMS_ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,24}$/;
export const SMS_APP_VERSION_PATTERN = /^[0-9A-Za-z.+_-]{1,32}$/;
export const SMS_DEVICE_LABEL_PATTERN = /^[A-Za-z0-9 ._-]{1,64}$/;

export function renderOtpSms(_purpose: SmsPurpose, otp: string, ttlSeconds: number): string {
  if (!/^[0-9]{6}$/.test(otp)) {
    throw new RangeError('OTP shape');
  }
  const minutes = Math.min(99, Math.max(1, Math.ceil(ttlSeconds / 60)));
  return `11Food&Ship: Ma OTP cua ban la ${otp}. Hieu luc ${minutes} phut. Khong chia se ma nay.`;
}

export const SMS_TEXT_PATTERN =
  /^(?:11Food&Ship: Ma OTP|11Ship: Ma (?:xac thuc dang ky|dat lai mat khau|kich hoat quan tri)) cua ban la [0-9]{6}\. Hieu luc [0-9]{1,2} phut\. Khong chia se ma nay\.$/;
