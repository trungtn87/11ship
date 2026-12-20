
import { Failure } from './accounts.js';
import { CommandResult } from './commands.js';

export type AppName = 'CUSTOMER' | 'SHOP' | 'DRIVER';

export interface AppPermissionRow {
  readonly app: AppName;
  readonly canView: boolean;
  readonly canReviewProfile: boolean;
  readonly canLock: boolean;
  readonly canManageCatalog: boolean;
  readonly canManageShops: boolean;
  readonly canCancelOrders: boolean;
}

export const RIGHT_KEYS = ['shop.payment.read', 'shop.payment.record', 'shop.entitlement.manage', 'wallet.read', 'wallet.topup.record', 'wallet.withdrawal.process', 'wallet.withdrawal.confirm', 'wallet.withdrawal.reconcile', 'report.read', 'report.export', 'audit.read', 'compliance.read', 'compliance.manage', 'compliance.hr.read', 'compliance.finance.read', 'compliance.approve', 'compliance.rules.manage', 'compliance.documents.read', 'compliance.documents.write', 'compliance.export'] as const;
export type RightKey = (typeof RIGHT_KEYS)[number];

export interface RightState {
  readonly key: RightKey;
  readonly granted: boolean;
  readonly version: number;
}

export interface AdministratorAccess {
  readonly userId: string;
  readonly fullName: string;
  readonly phoneMasked: string;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly membershipStatus: 'ACTIVE' | 'DISABLED';
  readonly membershipVersion: number;
  readonly createdAt: string;
  readonly liveSessions: number;
  readonly lastLoginAt: string | null;
  readonly permissions: readonly AppPermissionRow[];
  readonly fingerprint: string;
  readonly rights: readonly RightState[];
}

export interface AccessMatrix {
  readonly items: readonly AdministratorAccess[];
  readonly truncated: boolean;
}

export type AccessRead = { readonly kind: 'ready'; readonly matrix: AccessMatrix } | { readonly kind: 'not-wired'; readonly reason: string } | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number };

export type AccessCommand =
  | { readonly name: 'permissions'; readonly userId: string; readonly permissions: readonly AppPermissionRow[]; readonly fingerprint: string; readonly reason: string; readonly key: string }
  | { readonly name: 'lock' | 'unlock'; readonly userId: string; readonly version: number; readonly reason: string; readonly key: string }
  | { readonly name: 'revoke-sessions'; readonly userId: string; readonly reason: string; readonly key: string }
  | { readonly name: 'grant' | 'revoke'; readonly userId: string; readonly right: RightKey; readonly version: number; readonly key: string };

export interface AccessSource {
  read(): Promise<AccessRead>;
  command(command: AccessCommand): Promise<CommandResult>;
}

export const NOT_WIRED_ACCESS_REASON = 'Quản lý quyền ADMIN chưa được nối với máy chủ. Không có dữ liệu nào được hiển thị.';

export const NOT_WIRED_ACCESS: AccessSource = {
  read: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_ACCESS_REASON }),
  command: () => Promise.resolve({ kind: 'not-wired' }),
};

export const APP_LABEL: Record<AppName, string> = { CUSTOMER: 'Tài khoản khách hàng', SHOP: 'Quán', DRIVER: 'Shipper và giao hàng' };

export const RIGHT_LABEL: Record<RightKey, string> = {
  'shop.payment.read': 'Xem thanh toán và trao đổi của quán',
  'shop.payment.record': 'Ghi nhận tiền quán và gửi trao đổi',
  'shop.entitlement.manage': 'Cấp hoặc thu hồi quyền mở rộng thực đơn',
  'wallet.read': 'Xem phí dịch vụ và nạp tiền',
  'wallet.topup.record': 'Xác nhận nạp tiền (ghi tiền vào phí dịch vụ)',
  'wallet.withdrawal.process': 'Nhận xử lý và chuyển khoản yêu cầu hoàn',
  'wallet.withdrawal.confirm': 'Xác nhận đã chuyển tiền hoàn',
  'wallet.withdrawal.reconcile': 'Đối soát yêu cầu hoàn chưa rõ kết quả',
  'report.read': 'Xem báo cáo',
  'report.export': 'Xuất báo cáo',
  'compliance.read': 'Xem hồ sơ và lịch sử',
  'compliance.manage': 'Cập nhật hồ sơ và công việc',
  'compliance.hr.read': 'Xem nhân sự và BHXH',
  'compliance.approve': 'Duyệt, xác nhận và mở lại nghĩa vụ',
  'compliance.documents.read': 'Xem và tải tài liệu',
  'compliance.export': 'Xuất báo cáo hành chính',
  'compliance.documents.write': 'Nộp tài liệu và phiên bản mới',
  'compliance.rules.manage': 'Cấu hình quy tắc và lịch nhắc',
  'compliance.finance.read': 'Xem vốn, thuế và kế toán',
  'audit.read': 'Xem nhật ký',
};

export const ACCESS_REFUSAL: Record<string, string> = {
  ADMIN_ACCESS_NOT_FOUND: 'Không tìm thấy quản trị viên này.',
  ADMIN_ACCESS_STATE_CONFLICT: 'Trạng thái tài khoản đã khác: thao tác này không còn phù hợp. Hãy tải lại.',
  ADMIN_INPUT_INVALID: 'Thông tin không hợp lệ (cần ít nhất một quyền xem; lý do bắt buộc, tối đa 500 ký tự).',
  FINANCE_ADMIN_NOT_FOUND: 'Không tìm thấy quản trị viên này.',
};
