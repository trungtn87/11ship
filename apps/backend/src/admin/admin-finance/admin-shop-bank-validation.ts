import { AppError } from '../../platform/common/app-errors';

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

function exact(body: unknown, required: readonly string[]): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return invalid();
  }
  const proto = Object.getPrototypeOf(body) as unknown;
  const keys = Object.keys(body);
  if ((proto !== Object.prototype && proto !== null) || keys.length !== required.length || !required.every((key) => keys.includes(key))) {
    return invalid();
  }
  return body as Record<string, unknown>;
}

function token(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return invalid();
  }
  return value;
}

export function parseShopBankVerifyBody(body: unknown): { readonly versionToken: number } {
  return { versionToken: token(exact(body, ['version_token']).version_token) };
}

export function parseShopBankRejectBody(body: unknown): { readonly versionToken: number; readonly reason: string } {
  const parsed = exact(body, ['version_token', 'reason']);
  const reason = parsed.reason;
  if (typeof reason !== 'string') {
    return invalid();
  }
  const trimmed = reason.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if ([...trimmed].length < 1 || [...trimmed].length > 500 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    return invalid();
  }
  return { versionToken: token(parsed.version_token), reason: trimmed };
}
