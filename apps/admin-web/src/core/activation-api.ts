
import { ApiClient, ApiResult, record, str } from './api.js';

export const ACTIVATION_BASE = '/v1/admin-activation';

export type OtpStatus = 'NONE' | 'SUBMITTED' | 'EXPIRED' | 'LOCKED' | 'FAILED';
const OTP_STATUSES: readonly string[] = ['NONE', 'SUBMITTED', 'EXPIRED', 'LOCKED', 'FAILED'];

export type InvalidatedReason = 'REPLACED' | 'LINK_UNAVAILABLE' | 'PHONE_CONFLICT' | 'ATTEMPTS_EXHAUSTED';
const INVALIDATED_REASONS: readonly string[] = ['REPLACED', 'LINK_UNAVAILABLE', 'PHONE_CONFLICT', 'ATTEMPTS_EXHAUSTED'];

export type PhoneVerificationMode = 'REQUIRED' | 'DISABLED_TEST';
const PHONE_MODES: readonly string[] = ['REQUIRED', 'DISABLED_TEST'];

export interface OtpInfo {
  readonly status: OtpStatus;
  readonly delivery?: 'WAITING' | 'SENT';
  readonly resendAt?: string;
  readonly attemptsLeft?: number;
}

export type ActivationView =
  | {
      readonly state: 'STARTED';
      readonly expiresAt?: string;
      readonly csrfToken?: string;
      readonly otp?: OtpInfo;
      readonly phoneVerificationMode: PhoneVerificationMode;
      readonly passwordDeadline?: string;
      readonly restartRequired: boolean;
    }
  | {
      readonly state: 'OTP_VERIFIED';
      readonly expiresAt?: string;
      readonly csrfToken?: string;
      readonly passwordDeadline?: string;
      readonly restartRequired: boolean;
    }
  | { readonly state: 'PASSWORD_SET'; readonly expiresAt?: string; readonly csrfToken?: string }
  | { readonly state: 'TOTP_ISSUED'; readonly expiresAt?: string; readonly csrfToken?: string; readonly totpAttemptsLeft?: number }
  | { readonly state: 'COMPLETED' }
  | { readonly state: 'INVALIDATED'; readonly reason: InvalidatedReason; readonly canRestart: boolean; readonly csrfToken?: string };

export interface OtpRequested {
  readonly resendAt: string;
  readonly displayedCode?: string;
}

export interface Enrollment {
  readonly otpauthUri: string;
  readonly secret: string;
}

function posInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function otpOf(value: unknown): OtpInfo | undefined {
  const otp = record(value);
  if (otp === undefined || typeof otp.status !== 'string' || !OTP_STATUSES.includes(otp.status)) {
    return undefined;
  }
  const resendAt = str(otp.resend_at);
  const attemptsLeft = posInt(otp.attempts_left);
  const delivery = otp.delivery === 'WAITING' || otp.delivery === 'SENT' ? otp.delivery : undefined;
  return {
    status: otp.status as OtpStatus,
    ...(delivery === undefined ? {} : { delivery }),
    ...(resendAt === undefined ? {} : { resendAt }),
    ...(attemptsLeft === undefined ? {} : { attemptsLeft }),
  };
}

export function parseActivationView(data: Record<string, unknown>): ActivationView | undefined {
  if (data.phone_verification_mode !== undefined && (typeof data.phone_verification_mode !== 'string' || !PHONE_MODES.includes(data.phone_verification_mode))) {
    return undefined;
  }
  const phoneVerificationMode: PhoneVerificationMode = data.phone_verification_mode === 'DISABLED_TEST' ? 'DISABLED_TEST' : 'REQUIRED';
  const csrf = str(data.csrf_token);
  const withCsrf = csrf === undefined ? {} : { csrfToken: csrf };
  const expiresAtValue = str(data.expires_at);
  const expires = expiresAtValue === undefined ? {} : { expiresAt: expiresAtValue };
  switch (data.state) {
    case 'STARTED': {
      const otp = data.otp === undefined ? undefined : otpOf(data.otp);
      if (data.otp !== undefined && otp === undefined) {
        return undefined;
      }
      const startedDeadline = str(data.password_deadline);
      return {
        state: 'STARTED',
        ...expires,
        ...withCsrf,
        ...(otp === undefined ? {} : { otp }),
        phoneVerificationMode,
        ...(startedDeadline === undefined ? {} : { passwordDeadline: startedDeadline }),
        restartRequired: data.restart_required === true,
      };
    }
    case 'OTP_VERIFIED': {
      const passwordDeadline = str(data.password_deadline);
      return {
        state: 'OTP_VERIFIED',
        ...expires,
        ...withCsrf,
        ...(passwordDeadline === undefined ? {} : { passwordDeadline }),
        restartRequired: data.restart_required === true,
      };
    }
    case 'PASSWORD_SET':
      return { state: 'PASSWORD_SET', ...expires, ...withCsrf };
    case 'TOTP_ISSUED': {
      const totpAttemptsLeft = posInt(data.totp_attempts_left);
      return { state: 'TOTP_ISSUED', ...expires, ...withCsrf, ...(totpAttemptsLeft === undefined ? {} : { totpAttemptsLeft }) };
    }
    case 'COMPLETED':
      return { state: 'COMPLETED' };
    case 'INVALIDATED': {
      if (typeof data.reason !== 'string' || !INVALIDATED_REASONS.includes(data.reason)) {
        return undefined;
      }
      return { state: 'INVALIDATED', reason: data.reason as InvalidatedReason, canRestart: data.can_restart === true, ...withCsrf };
    }
    default:
      return undefined;
  }
}

export function viewFromStepInvalid(details: Readonly<Record<string, unknown>> | undefined): ActivationView | undefined {
  return details === undefined ? undefined : parseActivationView({ ...details });
}

export class AdminActivationApi extends ApiClient {
  start(token: string): Promise<ApiResult<ActivationView>> {
    return this.call({ method: 'POST', path: '/start', body: { token } }, parseActivationView, [200, 201]);
  }

  state(): Promise<ApiResult<ActivationView>> {
    return this.call({ method: 'GET', path: '/state' }, parseActivationView);
  }

  restart(csrf: string): Promise<ApiResult<ActivationView>> {
    return this.call({ method: 'POST', path: '/restart', body: {}, csrf }, parseActivationView, [200, 201]);
  }

  requestOtp(csrf: string): Promise<ApiResult<OtpRequested>> {
    return this.call(
      { method: 'POST', path: '/otp/request', body: {}, csrf },
      (data) => {
        const resendAt = str(data.resend_at);
        if (resendAt === undefined || data.delivery !== 'SUBMITTED') {
          return undefined;
        }
        const displayedCode = str(data.displayed_code);
        return { resendAt, ...(displayedCode === undefined ? {} : { displayedCode }) };
      },
      [202],
    );
  }

  verifyOtp(csrf: string, code: string): Promise<ApiResult<ActivationView>> {
    return this.call({ method: 'POST', path: '/otp/verify', body: { code }, csrf }, parseActivationView);
  }

  setPassword(csrf: string, password: string): Promise<ApiResult<ActivationView>> {
    return this.call({ method: 'POST', path: '/password', body: { password }, csrf }, parseActivationView);
  }

  enrollment(csrf: string): Promise<ApiResult<Enrollment>> {
    return this.call({ method: 'POST', path: '/totp/enrollment', body: {}, csrf }, (data) => {
      const otpauthUri = str(data.otpauth_uri);
      const secret = str(data.secret);
      if (data.state !== 'TOTP_ISSUED' || otpauthUri === undefined || !otpauthUri.startsWith('otpauth://totp/') || secret === undefined) {
        return undefined;
      }
      return { otpauthUri, secret };
    });
  }

  complete(csrf: string, code: string): Promise<ApiResult<ActivationView>> {
    return this.call({ method: 'POST', path: '/complete', body: { code }, csrf }, parseActivationView);
  }
}
