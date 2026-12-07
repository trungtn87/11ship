import { randomInt, timingSafeEqual } from 'node:crypto';
import { OtpHmacKey } from '../../platform/config/auth-config';
import { canonicalJson } from '../../platform/shared/json/safe-json';
import { OTP_DIGEST_DOMAIN, OTP_LENGTH } from './auth-constants';

export type RandomIntFn = (min: number, max: number) => number;

const OTP_SPACE = 10 ** OTP_LENGTH;
const OTP_SHAPE = new RegExp(`^[0-9]{${OTP_LENGTH}}$`);

export function generateOtp(random: RandomIntFn = randomInt): string {
  const value = random(0, OTP_SPACE);
  if (!Number.isInteger(value) || value < 0 || value >= OTP_SPACE) {
    throw new RangeError('random source returned an unexpected value');
  }
  return String(value).padStart(OTP_LENGTH, '0');
}

export function isOtpShape(value: unknown): value is string {
  return typeof value === 'string' && OTP_SHAPE.test(value);
}

export function computeOtpDigest(
  key: OtpHmacKey,
  verificationId: string,
  phoneNormalized: string,
  purpose: string,
  otp: string,
): string {
  return key.hmacSha256Hex(
    canonicalJson([OTP_DIGEST_DOMAIN, verificationId, phoneNormalized, purpose, otp]),
  );
}

const HEX_DIGEST = /^[0-9a-f]{64}$/;

export function digestsEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX_DIGEST.test(a) || !HEX_DIGEST.test(b)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
