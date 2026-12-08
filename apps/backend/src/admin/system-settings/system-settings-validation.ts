import { AppError } from '../../platform/common/app-errors';
import { parseReason } from '../admin-access/admin-access-validation';

export interface PhoneVerificationBody {
  readonly expectedVersion: number;
  readonly otpRegistrationEnabled: boolean;
  readonly otpPasswordResetEnabled: boolean;
  readonly reason: string | null;
}

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

export function parsePhoneVerificationBody(body: unknown): PhoneVerificationBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    invalid();
  }
  const proto = Object.getPrototypeOf(body) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    invalid();
  }
  const source = body as Record<string, unknown>;
  const keys = Object.keys(source).sort();
  if (keys.filter((key) => key !== 'reason').join(',') !== 'expected_version,otp_password_reset_enabled,otp_registration_enabled') {
    invalid();
  }
  const version = source.expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    invalid();
  }
  if (typeof source.otp_registration_enabled !== 'boolean' || typeof source.otp_password_reset_enabled !== 'boolean') {
    invalid();
  }
  return {
    expectedVersion: version,
    otpRegistrationEnabled: source.otp_registration_enabled,
    otpPasswordResetEnabled: source.otp_password_reset_enabled,
    reason: Object.hasOwn(source, 'reason') ? parseReason(source.reason) : null,
  };
}
