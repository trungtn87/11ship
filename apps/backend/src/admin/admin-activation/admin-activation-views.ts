import { ActivationErrorDetails } from '../../platform/common/app-errors';
import { OTP_WRONG_LIMIT, TOTP_WRONG_LIMIT } from './admin-activation-constants';
import { AttemptRow, ChallengeRow } from './admin-activation-repository';

export interface ViewInput {
  readonly attempt: AttemptRow;
  readonly newestChallenge: ChallengeRow | undefined;
  readonly invitation: { readonly status: string; readonly expiresAtMs: number };
  readonly nowMs: number;
}

export type OtpStatus = 'NONE' | 'SUBMITTED' | 'EXPIRED' | 'LOCKED' | 'FAILED';

const iso = (ms: number): string => new Date(ms).toISOString();

export function otpStatusOf(challenge: ChallengeRow | undefined, nowMs: number): OtpStatus {
  if (challenge === undefined) {
    return 'NONE';
  }
  switch (challenge.status) {
    case 'PENDING_DELIVERY':
    case 'PENDING':
      return nowMs >= challenge.expiresAtMs ? 'EXPIRED' : 'SUBMITTED';
    case 'LOCKED':
      return 'LOCKED';
    case 'DELIVERY_FAILED':
      return 'FAILED';
    default:
      return 'NONE';
  }
}

export function wireReason(reason: AttemptRow['invalidatedReason']): string {
  switch (reason) {
    case 'SUPERSEDED':
      return 'REPLACED';
    case 'INVITATION_CLOSED':
      return 'LINK_UNAVAILABLE';
    case 'PHONE_CONFLICT':
      return 'PHONE_CONFLICT';
    default:
      return 'ATTEMPTS_EXHAUSTED';
  }
}

export function stateGetsCsrf(attempt: AttemptRow): boolean {
  if (attempt.status === 'INVALIDATED') {
    return attempt.invalidatedReason === 'ATTEMPTS_EXHAUSTED';
  }
  return attempt.status !== 'COMPLETED';
}

export function passwordDeadlineMs(attempt: AttemptRow, windowMs: number): number | null {
  if (attempt.phoneVerificationMode === 'DISABLED_TEST') {
    return Math.min(attempt.createdAtMs + windowMs, attempt.expiresAtMs);
  }
  return attempt.otpVerifiedAtMs === null ? null : attempt.otpVerifiedAtMs + windowMs;
}

export function stateBody(input: ViewInput, csrf: string | undefined, passwordWindowMs: number): ActivationErrorDetails & Record<string, unknown> {
  const { attempt, nowMs } = input;
  const body: Record<string, string | number | boolean | null | Record<string, string | number | boolean | null>> = {
    state: attempt.status,
  };
  switch (attempt.status) {
    case 'STARTED': {
      if (attempt.phoneVerificationMode === 'DISABLED_TEST') {
        const deadline = passwordDeadlineMs(attempt, passwordWindowMs);
        body.password_deadline = deadline === null ? null : iso(deadline);
        body.restart_required = deadline !== null && nowMs > deadline;
        break;
      }
      const challenge = input.newestChallenge;
      const status = otpStatusOf(challenge, nowMs);
      const otp: Record<string, string | number | boolean | null> = { status };
      if (status === 'SUBMITTED' && challenge !== undefined) {
        otp.delivery = challenge.status === 'PENDING_DELIVERY' ? 'WAITING' : 'SENT';
        otp.resend_at = iso(challenge.resendNotBeforeMs);
        otp.attempts_left = Math.max(0, OTP_WRONG_LIMIT - challenge.attemptCount);
      }
      body.otp = otp;
      break;
    }
    case 'OTP_VERIFIED': {
      const deadline = passwordDeadlineMs(attempt, passwordWindowMs);
      body.password_deadline = deadline === null ? null : iso(deadline);
      body.restart_required = deadline !== null && nowMs > deadline;
      break;
    }
    case 'TOTP_ISSUED':
      body.totp_attempts_left = Math.max(0, TOTP_WRONG_LIMIT - attempt.totpAttemptCount);
      break;
    case 'COMPLETED':
      body.next = 'LOGIN';
      break;
    case 'INVALIDATED': {
      const exhausted = attempt.invalidatedReason === 'ATTEMPTS_EXHAUSTED';
      body.reason = wireReason(attempt.invalidatedReason);
      body.can_restart = exhausted && input.invitation.status === 'PENDING' && nowMs < input.invitation.expiresAtMs;
      break;
    }
    default:
      break;
  }
  if (attempt.status !== 'COMPLETED' && attempt.status !== 'INVALIDATED') {
    body.expires_at = iso(attempt.expiresAtMs);
    body.phone_verification_mode = attempt.phoneVerificationMode;
  }
  if (csrf !== undefined && stateGetsCsrf(attempt)) {
    body.csrf_token = csrf;
  }
  return body;
}
