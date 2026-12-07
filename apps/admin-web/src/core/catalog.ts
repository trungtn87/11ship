
import { Failure } from './accounts.js';

export type CatalogStatus = 'ACTIVE' | 'INACTIVE';
export type CatalogStatusFilter = CatalogStatus | 'ALL';

export const CATALOG_STATUS_LABEL: Record<CatalogStatus, string> = { ACTIVE: 'Đang dùng', INACTIVE: 'Ngừng dùng' };
export const CATALOG_FILTER_LABEL: Record<CatalogStatusFilter, string> = { ALL: 'Tất cả', ACTIVE: 'Đang dùng', INACTIVE: 'Ngừng dùng' };

export const CATALOG_PAGE_SIZE = 10;
export const NAME_MAX = 80;
export const ORDER_MAX = 100000;

export interface CategoryRow {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly status: CatalogStatus;
  readonly itemCount: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface CatalogFilter {
  readonly query: string;
  readonly status: CatalogStatusFilter;
  readonly page: number;
}

export const EMPTY_CATALOG_FILTER: CatalogFilter = { query: '', status: 'ALL', page: 1 };

export type CatalogRead =
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number }
  | { readonly kind: 'ready'; readonly rows: readonly CategoryRow[]; readonly total: number; readonly nextSortOrder: number };

export type CatalogList =
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number }
  | { readonly kind: 'empty'; readonly filtered: boolean }
  | { readonly kind: 'ready'; readonly rows: readonly CategoryRow[]; readonly total: number; readonly pages: number; readonly nextSortOrder: number };

export const NOT_WIRED_CATALOG_REASON = 'Nhóm món chưa được nối với máy chủ. Không có nhóm nào được hiển thị.';

export interface CategoryDraft {
  readonly name: string;
  readonly sortOrder: string;
  readonly status: CatalogStatus;
}

export interface DraftErrors {
  readonly name?: string;
  readonly sortOrder?: string;
}

export interface ValidDraft {
  readonly name: string;
  readonly sortOrder: number | null;
  readonly status: CatalogStatus;
}

export function normalizeCategoryName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;

export function validateCategoryDraft(draft: CategoryDraft, create: boolean): { readonly ok: true; readonly value: ValidDraft } | { readonly ok: false; readonly errors: DraftErrors } {
  const errors: { name?: string; sortOrder?: string } = {};
  const name = normalizeCategoryName(draft.name);
  const length = [...name].length;
  if (length === 0) {
    errors.name = 'Nhập tên nhóm.';
  } else if (length > NAME_MAX) {
    errors.name = `Tên nhóm tối đa ${String(NAME_MAX)} ký tự.`;
  } else if (FORBIDDEN.test(name)) {
    errors.name = 'Tên nhóm chứa ký tự không hợp lệ.';
  }
  const typed = draft.sortOrder.trim();
  let sortOrder: number | null = null;
  if (typed === '') {
    if (!create) {
      errors.sortOrder = 'Nhập thứ tự (số nguyên không âm).';
    }
  } else if (!/^[0-9]{1,6}$/.test(typed) || Number(typed) > ORDER_MAX) {
    errors.sortOrder = `Thứ tự là số nguyên từ 0 đến ${String(ORDER_MAX)}.`;
  } else {
    sortOrder = Number(typed);
  }
  if (errors.name !== undefined || errors.sortOrder !== undefined) {
    return { ok: false, errors };
  }
  return { ok: true, value: { name, sortOrder, status: draft.status } };
}

export type CatalogPhase = 'form' | 'working' | 'unknown' | 'conflict' | 'failed';

export type CatalogDialog =
  | {
      readonly kind: 'form';
      readonly mode: 'create' | 'edit';
      readonly id?: string;
      readonly draft: CategoryDraft;
      readonly errors: DraftErrors;
      readonly phase: CatalogPhase;
      readonly message?: string;
      readonly inactiveTwin?: boolean;
    }
  | {
      readonly kind: 'toggle';
      readonly id: string;
      readonly name: string;
      readonly to: CatalogStatus;
      readonly itemCount: number;
      readonly phase: CatalogPhase;
      readonly message?: string;
    };

export interface CatalogScreen {
  readonly name: 'categories';
  readonly filter: CatalogFilter;
  readonly list: CatalogList;
  readonly dialog?: CatalogDialog;
  readonly notice?: string;
}

export type CatalogCommand =
  | { readonly kind: 'create'; readonly name: string; readonly sortOrder: number | null; readonly status: CatalogStatus; readonly key: string }
  | { readonly kind: 'update'; readonly id: string; readonly version: number; readonly name: string; readonly sortOrder: number; readonly status: CatalogStatus; readonly key: string };

export type CatalogSaveResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'name-taken'; readonly inactive: boolean }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'session-expired' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSec?: number }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-wired' };

export interface CatalogQuery {
  readonly query: string;
  readonly status: CatalogStatusFilter;
  readonly page: number;
}

export interface CatalogSource {
  list(query: CatalogQuery): Promise<CatalogRead>;
  save(command: CatalogCommand): Promise<CatalogSaveResult>;
}

export const NOT_WIRED_CATALOG: CatalogSource = {
  list: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_CATALOG_REASON }),
  save: () => Promise.resolve({ kind: 'not-wired' }),
};

export const CATALOG_MESSAGE = {
  forbidden: 'Tài khoản này không còn quyền quản lý nhóm món.',
  rateLimited: 'Thao tác quá nhanh. Vui lòng thử lại sau ít phút.',
  rejected: 'Yêu cầu không hợp lệ. Hãy tải lại trang và thử lại.',
  notWired: 'Nhóm món chưa được nối với máy chủ.',
  notFound: 'Nhóm này không còn tồn tại. Danh sách đã được tải lại.',
  unknown: 'Chưa xác nhận được kết quả. Hãy kiểm tra lại danh sách; yêu cầu này không bị gửi lại tự động. “Thử lại” gửi đúng yêu cầu cũ, không tạo thêm nhóm.',
  conflict: 'Nhóm đã được thay đổi ở nơi khác. Hãy tải lại danh sách để xem dữ liệu hiện tại trước khi sửa. Nội dung bạn đã nhập vẫn còn trên màn hình này.',
  nameTaken: 'Đã có nhóm trùng tên này. Tên nhóm không phân biệt chữ hoa/thường và khoảng trắng thừa; dấu tiếng Việt vẫn được phân biệt.',
  nameTakenInactive: 'Đã có nhóm ngừng dùng trùng tên này. Hãy kích hoạt lại nhóm cũ thay vì tạo nhóm mới.',
} as const;

export function deactivateText(name: string): string {
  return `Ngừng dùng nhóm «${name}»? Chủ quán sẽ không chọn được nhóm này cho món mới. Các món đang thuộc nhóm vẫn được giữ nguyên.`;
}

export function activateText(name: string): string {
  return `Kích hoạt lại nhóm «${name}»? Nhóm sẽ xuất hiện lại trong bộ chọn của chủ quán.`;
}
