import { AppError } from '../../platform/common/app-errors';

// Strict parsers of the Administration decision on a shop bank account (Owner decision 2026-12-07). The shop comes from the path, the actor from the session. The body
// carries the exact version of the account that was read (`version_token`, taken from the queue) so that an account edited since is a different account.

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

/** POST verify: exact {version_token}. */
export function parseShopBankVerifyBody(body: unknown): { readonly versionToken: number } {
  return { versionToken: token(exact(body, ['version_token']).version_token) };
}

/** POST reject: exact {version_token, reason}; the reason is 1..500 characters of plain text. */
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
