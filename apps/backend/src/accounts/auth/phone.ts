import { AppError } from '../../platform/common/app-errors';
import { VN_MOBILE_PREFIXES } from './vn-mobile-prefixes.generated';

const VIETNAM_MOBILE = /^(?:\+84|84|0)([0-9]{9})$/;

const MAX_INPUT_LENGTH = 64;

export function normalizeVietnamPhone(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > MAX_INPUT_LENGTH) {
    return undefined;
  }
  const match = VIETNAM_MOBILE.exec(input.trim());
  if (match === null) {
    return undefined;
  }
  return `+84${match[1]}`;
}

export function requireNormalizedPhone(input: unknown): string {
  const normalized = normalizeVietnamPhone(input);
  if (normalized === undefined) {
    throw new AppError('INVALID_PHONE');
  }
  return normalized;
}

export function isAllocatedMobile(normalized: string, prefixes: readonly string[] = VN_MOBILE_PREFIXES): boolean {
  if (!/^\+84[0-9]{9}$/.test(normalized)) {
    return false;
  }
  const national = `0${normalized.slice(3)}`;
  return prefixes.some((prefix) => national.startsWith(prefix));
}

export function normalizeVietnamMobile(input: unknown, prefixes: readonly string[] = VN_MOBILE_PREFIXES): string | undefined {
  const normalized = normalizeVietnamPhone(input);
  return normalized !== undefined && isAllocatedMobile(normalized, prefixes) ? normalized : undefined;
}

export function requireVietnamMobile(input: unknown): string {
  const normalized = normalizeVietnamMobile(input);
  if (normalized === undefined) {
    throw new AppError('INVALID_PHONE');
  }
  return normalized;
}
