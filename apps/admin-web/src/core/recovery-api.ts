
import { ApiClient, ApiResult } from './api.js';

export const RECOVERY_BASE = '/v1/admin-recovery';

export type RecoveryMode = 'SMS_OTP' | 'UNAVAILABLE';

export interface OtpRequested {
  readonly verificationId: string;
  readonly resendAfterSeconds: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class AdminRecoveryApi extends ApiClient {
  config(): Promise<ApiResult<RecoveryMode>> {
    return this.call({ method: 'GET', path: '/config' }, (data) => {
      const keys = Object.keys(data);
      return keys.length === 1 && (data.mode === 'SMS_OTP' || data.mode === 'UNAVAILABLE') ? data.mode : undefined;
    });
  }

  requestOtp(phone: string): Promise<ApiResult<OtpRequested>> {
    return this.call({ method: 'POST', path: '/otp', body: { phone } }, (data) => {
      const id = data.verification_id;
      const resend = data.resend_after_seconds;
      if (typeof id !== 'string' || !UUID.test(id)) {
        return undefined;
      }
      return { verificationId: id, resendAfterSeconds: typeof resend === 'number' && Number.isSafeInteger(resend) && resend >= 0 ? resend : 60 };
    });
  }

  verifyOtp(verificationId: string, otp: string): Promise<ApiResult<string>> {
    return this.call({ method: 'POST', path: `/otp/${verificationId}/verify`, body: { otp } }, (data) =>
      typeof data.verification_token === 'string' && data.verification_token.length > 0 ? data.verification_token : undefined,
    );
  }

  reset(verificationToken: string, password: string, idempotencyKey: string): Promise<ApiResult<'LOGIN'>> {
    return this.call({ method: 'POST', path: '/reset', body: { verification_token: verificationToken, password }, idempotencyKey }, (data) =>
      data.next === 'LOGIN' ? 'LOGIN' : undefined,
    );
  }
}
