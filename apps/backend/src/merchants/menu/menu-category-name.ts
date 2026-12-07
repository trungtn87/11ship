
export const CATEGORY_NAME_MAX = 80;
export const CATEGORY_ORDER_MAX = 100000;

const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;

export function normalizeCategoryName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const collapsed = raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const length = [...collapsed].length;
  if (length < 1 || length > CATEGORY_NAME_MAX || FORBIDDEN.test(collapsed)) {
    return undefined;
  }
  return collapsed;
}

export function categoryNameKey(normalized: string): string {
  return normalized.toLowerCase();
}
