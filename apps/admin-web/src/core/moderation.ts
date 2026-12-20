import { Failure } from './accounts.js';
import { CommandResult } from './commands.js';

export const REASON_MAX = 500;
export const TERM_MAX = 60;
export const PENDING_PAGE_SIZE = 20;
export const SWITCH_OFF_NOTICE = 'Kiểm duyệt đang tắt: món mới hiện ngay, danh sách này chỉ còn các món chờ trước đó';

export type TermKind = 'BANNED' | 'WATCH';
export const TERM_KINDS: readonly TermKind[] = ['BANNED', 'WATCH'];
export const TERM_KIND_LABEL: Record<TermKind, { readonly title: string; readonly hint: string }> = {
  BANNED: { title: 'Từ cấm', hint: 'Món chứa từ này bị từ chối tự động.' },
  WATCH: { title: 'Từ cần xem', hint: 'Món chứa từ này vào danh sách chờ duyệt.' },
};

export interface DishContent {
  readonly name: string;
  readonly description: string | null;
  readonly imageUrl: string | null;
  readonly priceVnd: number;
  readonly categoryName: string;
}

export interface PendingDish {
  readonly itemId: string;
  readonly shopName: string;
  readonly version: number;
  readonly suspectReason: string | null;
  readonly createdAt: string;
  readonly proposed: DishContent;
  readonly categoryNote: string | null;
  readonly live: DishContent | null;
}

export interface Term {
  readonly id: string;
  readonly kind: TermKind;
  readonly term: string;
}

export type ModerationCommand =
  | { readonly name: 'approve'; readonly itemId: string; readonly version: number; readonly key: string }
  | { readonly name: 'reject'; readonly itemId: string; readonly version: number; readonly reason: string; readonly key: string }
  | { readonly name: 'add-term'; readonly kind: TermKind; readonly term: string; readonly key: string }
  | { readonly name: 'remove-term'; readonly termId: string; readonly key: string };

export type ModerationResult = CommandResult | { readonly kind: 'duplicate' };

type Read<T> = ({ readonly kind: 'ready' } & T) | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number } | { readonly kind: 'not-wired'; readonly reason: string };

export type PendingRead = Read<{ readonly items: readonly PendingDish[]; readonly total: number }>;
export type TermsRead = Read<{ readonly terms: readonly Term[] }>;

export interface ModerationSource {
  pending(page: number): Promise<PendingRead>;
  terms(): Promise<TermsRead>;
  command(command: ModerationCommand): Promise<ModerationResult>;
}

const NOT_WIRED_REASON = 'Duyệt món chưa được nối với máy chủ. Không có dữ liệu nào được hiển thị.';

export const NOT_WIRED_MODERATION: ModerationSource = {
  pending: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_REASON }),
  terms: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_REASON }),
  command: () => Promise.resolve({ kind: 'not-wired' }),
};

export const MODERATION_REFUSAL: Record<string, string> = {
  MENU_VISIBLE_LIMIT_REACHED: 'Quán đã đủ số món hiển thị nên chưa duyệt được. Chủ quán cần ẩn bớt món hoặc được mở rộng thực đơn.',
  MENU_TERM_NOT_FOUND: 'Từ khóa này không còn trong danh sách.',
  ADMIN_INPUT_INVALID: 'Thông tin không hợp lệ.',
};

export const STALE_CODES: readonly string[] = ['MENU_REVIEW_NOT_PENDING', 'MENU_ITEM_NOT_FOUND', 'MENU_TERM_NOT_FOUND'];
export const STALE_NOTICE = 'Dữ liệu vừa thay đổi hoặc không còn chờ xử lý. Danh sách đã được tải lại.';

export const normalizeLine = (text: string): string => text.normalize('NFC').replace(/\s+/gu, ' ').trim();

export function lineError(text: string, max: number, label: string): string | null {
  const value = normalizeLine(text);
  if (value === '') {
    return `Nhập ${label}.`;
  }
  return [...value].length > max ? `Tối đa ${String(max)} ký tự.` : null;
}
