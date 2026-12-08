import { AppError } from '../../platform/common/app-errors';
import { parseCanonicalToken } from '../../accounts/auth/tokens';
import { parsePassword } from '../../accounts/auth/auth-validation';
import { isTotpCodeShape } from '../admin-auth/totp';
import { isOtpShape } from '../../accounts/auth/otp';
import { MAX_BODY_BYTES } from './admin-activation-constants';

function invalidInput(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

function exactObject(body: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return invalidInput();
  }
  const present = Object.keys(body);
  if (present.length !== keys.length || !keys.every((key) => present.includes(key))) {
    return invalidInput();
  }
  return body as Record<string, unknown>;
}

const JSON_CONTENT_TYPE = /^application\/json\s*(;.*)?$/i;

export function isJsonContentType(header: unknown): boolean {
  return typeof header === 'string' && JSON_CONTENT_TYPE.test(header);
}

export function declaredBodyTooLarge(contentLength: unknown): boolean {
  if (typeof contentLength !== 'string') {
    return false;
  }
  const value = Number(contentLength);
  return !Number.isSafeInteger(value) || value < 0 || value > MAX_BODY_BYTES;
}

export function serializedBodyTooLarge(body: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(body) ?? '', 'utf8') > MAX_BODY_BYTES;
  } catch {
    return true;
  }
}

export function parseEmptyBody(body: unknown): void {
  exactObject(body, []);
}

export function parseStartBody(body: unknown): string {
  const parsed = exactObject(body, ['token']);
  return parseCanonicalToken(parsed.token) ?? invalidInput();
}

export function parseOtpCodeBody(body: unknown): string {
  const parsed = exactObject(body, ['code']);
  return isOtpShape(parsed.code) ? parsed.code : invalidInput();
}

export function parseTotpCodeBody(body: unknown): string {
  const parsed = exactObject(body, ['code']);
  return isTotpCodeShape(parsed.code) ? parsed.code : invalidInput();
}

export function parsePasswordBody(body: unknown): string {
  const parsed = exactObject(body, ['password']);
  try {
    return parsePassword(parsed.password);
  } catch {
    return invalidInput();
  }
}
