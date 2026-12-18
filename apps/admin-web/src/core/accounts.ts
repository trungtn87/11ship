
import { Grants } from './menu.js';
import { normalizeReason, REASON_MAX } from './inputs.js';

export { REASON_MAX };

export type UserRole = 'CUSTOMER' | 'SHOP_OWNER' | 'DRIVER';
export type UserStatus = 'ACTIVE' | 'LOCKED';

export const USER_ROLE_LABEL: Record<UserRole, string> = { CUSTOMER: 'Khách hàng', SHOP_OWNER: 'Chủ quán', DRIVER: 'Shipper' };
export const USER_STATUS_LABEL: Record<UserStatus, string> = { ACTIVE: 'Hoạt động', LOCKED: 'Đang khóa' };

export type Failure = 'offline' | 'timeout' | 'forbidden' | 'session-expired' | 'rate-limited' | 'unknown' | 'invalid-data';

export type ListState<Row> =
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'loading' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'rows'; readonly rows: readonly Row[]; readonly nextCursor: string | null; readonly loadingMore?: boolean }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number };

export interface UserRow {
  readonly id: string;
  readonly fullName: string | null;
  readonly phoneMasked: string;
  readonly roles: readonly UserRole[];
  readonly status: UserStatus;
  readonly createdAt: string;
}

export interface UserFilter {
  readonly query: string;
  readonly role: UserRole | 'ALL';
  readonly status: UserStatus | 'ALL';
}

export const EMPTY_USER_FILTER: UserFilter = { query: '', role: 'ALL', status: 'ALL' };

export interface UsersScreen {
  readonly name: 'users';
  readonly filter: UserFilter;
  readonly state: ListState<UserRow>;
}

export interface TimelineEvent {
  readonly at: string;
  readonly label: string;
  readonly actor?: string;
  readonly reason?: string;
}

export type LockCategory = 'VIOLATION' | 'SECURITY';
export type LockReasonKind = 'DELETE_REQUEST' | LockCategory;
export type LifecycleAction = 'LOCK' | 'UNLOCK' | 'DELETE';
export type LifecycleBlock = 'ALREADY_LOCKED' | 'ACTIVE_WORK' | null;

export const LOCK_REASON_LABEL: Record<LockReasonKind, string> = {
  DELETE_REQUEST: 'Khóa theo yêu cầu xóa tài khoản',
  VIOLATION: 'Khóa do vi phạm',
  SECURITY: 'Khóa vì lý do bảo mật',
};
export const LOCK_CATEGORY_LABEL: Record<LockCategory, string> = { VIOLATION: 'Vi phạm', SECURITY: 'Bảo mật' };

export const RELATED_DATA_LABEL: Readonly<Record<string, string>> = {
  SHOP: 'Quán',
  DRIVER_PROFILE: 'Hồ sơ xế',
  ORDERS: 'Đơn hàng',
  DELIVERIES: 'Giao hàng',
  WALLET: 'Phí dịch vụ và lịch sử giao dịch',
  REVIEWS: 'Đánh giá',
  DISPUTES: 'Khiếu nại',
  LINKED_RECORDS: 'Dữ liệu khác gắn với tài khoản',
};

export interface UserLifecycle {
  readonly lockReason: LockReasonKind | null;
  readonly lockedAt: string | null;
  readonly relatedData: readonly string[];
  readonly activeWork: readonly string[];
  readonly deleteEffect: 'DELETE_PERMANENTLY' | 'LOCK';
  readonly lockBlockedReason: LifecycleBlock;
  readonly deleteBlockedReason: LifecycleBlock;
}

export interface UserConsent {
  readonly current: { readonly termsVersion: string; readonly privacyVersion: string } | null;
  readonly acceptedCurrent: boolean | null;
  readonly history: readonly { readonly termsVersion: string; readonly privacyVersion: string; readonly acceptedAt: string; readonly clientApp: string }[];
}

export interface UserDetail extends UserRow {
  readonly version: number;
  readonly profile: {
    readonly customer?: { readonly fullName: string | null };
    readonly shop?: { readonly name: string | null; readonly state: string };
    readonly driver?: { readonly state: string };
  };
  readonly events: readonly TimelineEvent[];
  readonly allowedActions: readonly LifecycleAction[];
  readonly phoneVerified: boolean;
  readonly lifecycle: UserLifecycle;
  readonly consent?: UserConsent;
}

export type UserDetailState =
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'loading' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number }
  | { readonly kind: 'ready'; readonly user: UserDetail };

export type LockPhase = 'form' | 'working' | 'unknown' | 'conflict' | 'failed' | 'done';

export interface LockDialog {
  readonly action: LifecycleAction;
  readonly reason: string;
  readonly category?: LockCategory;
  readonly phase: LockPhase;
  readonly error?: string;
}

export interface UserDetailScreen {
  readonly name: 'user';
  readonly id: string;
  readonly state: UserDetailState;
  readonly dialog?: LockDialog;
}

export type AdministratorStatus = 'ACTIVE' | 'PENDING' | 'LOCKED';
export const ADMINISTRATOR_STATUS_LABEL: Record<AdministratorStatus, string> = { ACTIVE: 'Hoạt động', PENDING: 'Chờ kích hoạt', LOCKED: 'Đang khóa' };

export interface AdministratorRow {
  readonly id: string;
  readonly fullName: string;
  readonly phoneMasked: string;
  readonly scopes: readonly string[];
  readonly status: AdministratorStatus;
  readonly createdAt: string;
}

export interface AdministratorFilter {
  readonly query: string;
  readonly status: AdministratorStatus | 'ALL';
}

export const EMPTY_ADMIN_FILTER: AdministratorFilter = { query: '', status: 'ALL' };

export interface AdministratorsScreen {
  readonly name: 'administrators';
  readonly filter?: AdministratorFilter;
  readonly state: ListState<AdministratorRow>;
}

export const NOT_WIRED_REASON = {
  users: 'Danh sách người dùng đang chờ kết nối máy chủ. Chưa có dữ liệu thật nên không hiển thị dòng nào.',
  user: 'Chi tiết người dùng đang chờ kết nối máy chủ.',
  administrators: 'Danh sách quản trị viên chưa có giao diện lập trình để đọc. Cần bổ sung hợp đồng trước khi nối.',
} as const;

export type LockResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'deleted' }
  | { readonly kind: 'has-active-work' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'review-required' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'session-expired' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSec?: number }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-wired' };

export interface LockCommand {
  readonly id: string;
  readonly action: LifecycleAction;
  readonly category?: LockCategory;
  readonly version: number;
  readonly reason: string;
  readonly key: string;
}

export const LOCK_MESSAGE = {
  reviewRequired: 'Chưa thể khóa hoặc mở khóa tài khoản này vì tác động tới nghiệp vụ chưa được rà soát. Không có thay đổi nào được ghi.',
  forbidden: 'Bạn không có quyền khóa hoặc mở khóa tài khoản này (cần quyền Xem và Khóa ở mọi ứng dụng của tài khoản).',
  rateLimited: 'Thao tác quá nhanh. Vui lòng thử lại sau ít phút.',
  rejected: 'Yêu cầu không hợp lệ. Hãy kiểm tra lại lý do và thử lại.',
  notWired: 'Khóa và mở khóa chưa được nối với máy chủ.',
  activeWork: 'Không thể khóa hoặc xóa lúc này vì tài khoản còn đơn hàng, đơn giao hàng hoặc khoản tiền đang xử lý (xem mục "Đang xử lý" của tài khoản). Hãy chờ các mục này hoàn tất hoặc bị hủy rồi thử lại. Không có thay đổi nào được ghi.',
  unverified: 'Chưa kiểm tra được đơn hàng, đơn giao hàng và dữ liệu liên quan của tài khoản này nên hệ thống không khóa hoặc xóa. Không có thay đổi nào được ghi. Hãy thử lại sau; nếu vẫn lỗi, báo kỹ thuật.',
} as const;

export type PageState<Row> = ListState<Row> | { readonly kind: 'cursor-invalid' };

export type GrantsResult =
  | { readonly kind: 'ok'; readonly grants: Grants; readonly roles: readonly UserRole[] }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number };

export interface AccountsSource {
  grants(): Promise<GrantsResult>;
  users(filter: UserFilter, cursor: string | null): Promise<PageState<UserRow>>;
  user(id: string): Promise<UserDetailState>;
  administrators(filter: AdministratorFilter, cursor: string | null): Promise<PageState<AdministratorRow>>;
  lock(command: LockCommand): Promise<LockResult>;
}

export const NOT_WIRED_SOURCE: AccountsSource = {
  grants: () => Promise.resolve({ kind: 'ok', grants: new Set(), roles: [] }),
  users: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_REASON.users }),
  user: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_REASON.user }),
  administrators: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_REASON.administrators }),
  lock: () => Promise.resolve({ kind: 'not-wired' }),
};

export function validateReason(raw: string): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly message: string } {
  const value = normalizeReason(raw);
  if (value !== undefined) {
    return { ok: true, value };
  }
  return { ok: false, message: raw.trim().length === 0 ? 'Nhập lý do.' : `Lý do tối đa ${REASON_MAX} ký tự.` };
}
