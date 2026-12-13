import { parseReason } from '../admin-access/admin-access-validation';
import { AppError } from '../../platform/common/app-errors';
import { OTP_POLICY_BOUNDS, OTP_POLICY_KEYS, OtpPolicyValues } from '../../accounts/auth/otp-policy-repository';

export interface OtpPolicyBody {
  readonly expectedVersion: number;
  readonly values: OtpPolicyValues;
  readonly reason: string | null;
}

const invalid = (): never => {
  throw new AppError('ADMIN_INPUT_INVALID');
};

export function parseOtpPolicyBody(body: unknown): OtpPolicyBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return invalid();
  }
  const proto = Object.getPrototypeOf(body) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return invalid();
  }
  const source = body as Record<string, unknown>;
  const allowed = new Set<string>(['expected_version', 'reason', ...OTP_POLICY_KEYS]);
  if (Object.keys(source).some((key) => !allowed.has(key))) {
    return invalid();
  }
  const version = source.expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    return invalid();
  }
  const values: Record<string, number> = {};
  for (const key of OTP_POLICY_KEYS) {
    const value = source[key];
    const bounds = OTP_POLICY_BOUNDS[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < bounds.min || value > bounds.max) {
      return invalid();
    }
    values[key] = value;
  }
  if ((values.phone_per_hour as number) > (values.phone_per_day as number)) {
    return invalid();
  }
  return { expectedVersion: version, values: values as unknown as OtpPolicyValues, reason: Object.hasOwn(source, 'reason') ? parseReason(source.reason) : null };
}
