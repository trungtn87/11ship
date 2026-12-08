
const VIETNAM_MOBILE = /^(?:\+84|84|0)[0-9]{9}$/;
const MAX_PHONE_INPUT = 64;

export function isValidPhone(input: string): boolean {
  return input.length <= MAX_PHONE_INPUT && VIETNAM_MOBILE.test(input.trim());
}

const CODE_LENGTH = 6;

export function sanitizeCodeInput(raw: string): string {
  let digits = '';
  for (const char of raw) {
    if (char >= '0' && char <= '9') {
      digits += char;
      if (digits.length === CODE_LENGTH) {
        break;
      }
    }
  }
  return digits;
}

export function isCompleteCode(code: string): boolean {
  return /^[0-9]{6}$/.test(code);
}

export function groupSecret(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, '$1 ');
}

export const FULL_NAME_MAX = 120;
export const NOTE_MAX = 1000;
export const REASON_MAX = 500;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

function codePoints(text: string): number {
  return [...text].length;
}

export function normalizeFullName(input: string): string | undefined {
  const trimmed = input.trim();
  const length = codePoints(trimmed);
  return length >= 1 && length <= FULL_NAME_MAX ? trimmed : undefined;
}

export function normalizeNote(input: string): string | null | undefined {
  if (codePoints(input) > NOTE_MAX) {
    return undefined;
  }
  return input.length === 0 ? null : input;
}

export function normalizeReason(input: string): string | undefined {
  const trimmed = input.trim();
  const length = codePoints(trimmed);
  return length >= 1 && length <= REASON_MAX ? trimmed : undefined;
}

function isWellFormed(text: string): boolean {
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

export interface PermissionDraft {
  readonly canView: boolean;
  readonly canReviewProfile: boolean;
  readonly canLock: boolean;
  readonly canManageCatalog?: boolean;
  readonly canManageShops?: boolean;
  readonly canCancelOrders?: boolean;
}

export type PermissionsDraft = Readonly<Record<'CUSTOMER' | 'SHOP' | 'DRIVER', PermissionDraft>>;

export const EMPTY_PERMISSIONS: PermissionsDraft = {
  CUSTOMER: { canView: false, canReviewProfile: false, canLock: false },
  SHOP: { canView: false, canReviewProfile: false, canLock: false },
  DRIVER: { canView: false, canReviewProfile: false, canLock: false },
};

export function togglePermission(
  draft: PermissionsDraft,
  app: 'CUSTOMER' | 'SHOP' | 'DRIVER',
  right: 'canView' | 'canReviewProfile' | 'canLock' | 'canManageCatalog' | 'canManageShops' | 'canCancelOrders',
  value: boolean,
): PermissionsDraft {
  if ((app === 'CUSTOMER' && right === 'canReviewProfile') || (app !== 'SHOP' && (right === 'canManageCatalog' || right === 'canManageShops')) || (app !== 'DRIVER' && right === 'canCancelOrders')) {
    return draft;
  }
  const current = draft[app];
  let next: PermissionDraft = { ...current, [right]: value };
  if (right === 'canView' && !value) {
    next = { canView: false, canReviewProfile: false, canLock: false };
  } else if (right !== 'canView' && value) {
    next = { ...next, canView: true };
  }
  return { ...draft, [app]: next };
}

export function hasAnyPermission(draft: PermissionsDraft): boolean {
  return draft.CUSTOMER.canView || draft.SHOP.canView || draft.DRIVER.canView;
}
