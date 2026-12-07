
export const OTP_LENGTH = 6;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const PERSON_NAME_MAX = 120;
export const SHOP_NAME_MAX = 120;
export const ADDRESS_MAX = 500;
export const ZALO_MAX = 160;
export const FACEBOOK_MAX = 300;
export const PLATE_MAX = 32;

const VIETNAM_MOBILE = /^(?:\+84|84|0)[0-9]{9}$/;
const MAX_PHONE_INPUT = 64;

export function isValidPhone(input: string): boolean {
  return input.length <= MAX_PHONE_INPUT && VIETNAM_MOBILE.test(input.trim());
}

export function maskPhone(input: string): string | undefined {
  if (!isValidPhone(input)) {
    return undefined;
  }
  const trimmed = input.trim();
  const national = trimmed.startsWith('+84') ? `0${trimmed.slice(3)}` : trimmed.startsWith('84') ? `0${trimmed.slice(2)}` : trimmed;
  return `${national.slice(0, 3)} •••• ${national.slice(7)}`;
}

export function sanitizeOtp(raw: string): string {
  let digits = '';
  for (const char of raw) {
    if (char >= '0' && char <= '9') {
      digits += char;
      if (digits.length === OTP_LENGTH) {
        break;
      }
    }
  }
  return digits;
}

export function extractOtp(raw: string): string {
  const standalone = /(?<![0-9])[0-9]{6}(?![0-9])/.exec(raw);
  return standalone === null ? sanitizeOtp(raw) : standalone[0];
}

export function isCompleteOtp(code: string): boolean {
  return /^[0-9]{6}$/.test(code);
}

function codePoints(text: string): number {
  return [...text].length;
}

export function isWellFormed(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return false;
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function isValidPassword(password: string): boolean {
  const length = codePoints(password);
  return length >= PASSWORD_MIN && length <= PASSWORD_MAX && isWellFormed(password);
}

export function normalizePersonName(input: string): string | undefined {
  if (!isWellFormed(input)) {
    return undefined;
  }
  const collapsed = input.normalize('NFC').replace(/\p{White_Space}+/gu, ' ').trim();
  if (/[\p{Cc}\p{Cf}]/u.test(collapsed)) {
    return undefined;
  }
  const length = codePoints(collapsed);
  return length >= 1 && length <= PERSON_NAME_MAX ? collapsed : undefined;
}

export function normalizeRequiredText(input: string, max: number): string | undefined {
  if (!isWellFormed(input)) {
    return undefined;
  }
  const trimmed = input.trim();
  const length = codePoints(trimmed);
  return length >= 1 && length <= max ? trimmed : undefined;
}

export type Optional<T> = { readonly ok: true; readonly value: T | null } | { readonly ok: false };

export function normalizeOptionalLink(input: string, max: number): Optional<string> {
  const trimmed = input.trim();
  if (trimmed === '') {
    return { ok: true, value: null };
  }
  if (!isWellFormed(trimmed) || codePoints(trimmed) > max) {
    return { ok: false };
  }
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:' ? { ok: true, value: trimmed } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export function normalizePlate(input: string): Optional<string> {
  const trimmed = input.trim();
  if (trimmed === '') {
    return { ok: true, value: null };
  }
  if (!isWellFormed(trimmed) || codePoints(trimmed) > PLATE_MAX || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function isValidCoordinatePair(latitude: number, longitude: number): boolean {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}
