import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';

export const DEFAULT_AUTH_OTP_TTL_SECONDS = 300;
export const MIN_AUTH_OTP_TTL_SECONDS = 30;
export const MAX_AUTH_OTP_TTL_SECONDS = 600;

export const DEFAULT_AUTH_OTP_RESEND_SECONDS = 60;
export const MIN_AUTH_OTP_RESEND_SECONDS = 1;
export const MAX_AUTH_OTP_RESEND_SECONDS = 300;

export const DEFAULT_AUTH_OTP_MAX_ATTEMPTS = 3;
export const MIN_AUTH_OTP_MAX_ATTEMPTS = 1;
export const MAX_AUTH_OTP_MAX_ATTEMPTS = 10;

export const DEFAULT_AUTH_PROOF_TTL_SECONDS = 600;
export const MIN_AUTH_PROOF_TTL_SECONDS = 60;
export const MAX_AUTH_PROOF_TTL_SECONDS = 1800;

export const DEFAULT_AUTH_SESSION_TTL_SECONDS = 604_800;
export const MIN_AUTH_SESSION_TTL_SECONDS = 300;
export const MAX_AUTH_SESSION_TTL_SECONDS = 2_592_000;

export const AUTH_OTP_HMAC_SECRET_BYTES = 32;

const SECRET_BASE64 = /^[A-Za-z0-9+/]{43}=$/;

export class OtpHmacKey {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (!Buffer.isBuffer(key) || key.length !== AUTH_OTP_HMAC_SECRET_BYTES) {
      throw new RangeError('OTP HMAC key must be exactly 32 bytes');
    }
    this.#key = Buffer.from(key);
    Object.freeze(this);
  }

  hmacSha256Hex(message: string): string {
    return createHmac('sha256', this.#key).update(message, 'utf8').digest('hex');
  }

  toJSON(): string {
    return '[REDACTED]';
  }

  toString(): string {
    return '[REDACTED]';
  }

  [inspect.custom](): string {
    return 'OtpHmacKey { [REDACTED] }';
  }
}

export function parseOtpHmacSecret(raw: string): OtpHmacKey | undefined {
  if (typeof raw !== 'string' || !SECRET_BASE64.test(raw)) {
    return undefined;
  }
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length !== AUTH_OTP_HMAC_SECRET_BYTES || bytes.toString('base64') !== raw) {
    return undefined;
  }
  return new OtpHmacKey(bytes);
}

export interface AuthConfig {
  readonly otpTtlSeconds: number;
  readonly otpResendSeconds: number;
  readonly otpMaxAttempts: number;
  readonly proofTtlSeconds: number;
  readonly sessionTtlSeconds: number;
  readonly otpHmacKey: OtpHmacKey;
  readonly zaloIdKey?: OtpHmacKey;
}
