
import { Failure } from './accounts.js';

export type SettingKey = 'otp_registration_enabled' | 'otp_password_reset_enabled';

export const SETTING_LABEL: Record<SettingKey, string> = {
  otp_registration_enabled: 'Xác minh số điện thoại khi đăng ký',
  otp_password_reset_enabled: 'Xác minh số điện thoại khi quên mật khẩu',
};

export interface SettingChange {
  readonly id: string;
  readonly key: SettingKey;
  readonly oldValue: boolean;
  readonly newValue: boolean;
  readonly changedBy: string;
  readonly changedAt: string;
}

export interface PhoneVerificationSettings {
  readonly version: number;
  readonly otpRegistrationEnabled: boolean;
  readonly otpPasswordResetEnabled: boolean;
  readonly updatedAt: string | null;
  readonly history: readonly SettingChange[];
}

export type SettingsState =
  | { readonly kind: 'not-wired'; readonly reason: string }
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly failure: Failure; readonly retryAfterSec?: number }
  | { readonly kind: 'ready'; readonly settings: PhoneVerificationSettings };

export interface SettingsDraft {
  readonly otpRegistrationEnabled: boolean;
  readonly otpPasswordResetEnabled: boolean;
}

export type SettingsPhase = 'idle' | 'working' | 'unknown' | 'conflict' | 'failed' | 'saved';

export interface SettingsScreen {
  readonly name: 'settings';
  readonly state: SettingsState;
  readonly draft?: SettingsDraft;
  readonly phase: SettingsPhase;
  readonly error?: string;
}

export const NOT_WIRED_SETTINGS_REASON = 'Cài đặt hệ thống chưa được nối với máy chủ. Không có giá trị nào được hiển thị.';

export interface SaveCommand {
  readonly version: number;
  readonly otpRegistrationEnabled: boolean;
  readonly otpPasswordResetEnabled: boolean;
  readonly key: string;
}

export type SaveResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'session-expired' }
  | { readonly kind: 'rate-limited'; readonly retryAfterSec?: number }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-wired' };

export const SETTINGS_MESSAGE = {
  forbidden: 'Chỉ tài khoản SYSTEM được xem và sửa cài đặt hệ thống.',
  rateLimited: 'Thao tác quá nhanh. Vui lòng thử lại sau ít phút.',
  rejected: 'Yêu cầu không hợp lệ. Hãy tải lại trang và thử lại.',
  notWired: 'Cài đặt hệ thống chưa được nối với máy chủ.',
  unknown: 'Chưa xác nhận được kết quả. Hãy kiểm tra lại giá trị hiện tại; yêu cầu này không bị gửi lại tự động. “Thử lại” gửi đúng yêu cầu cũ, không tạo thêm thay đổi.',
  conflict: 'Cài đặt đã được thay đổi ở nơi khác. Hãy tải lại để xem giá trị hiện tại trước khi sửa.',
} as const;

export interface SettingsSource {
  read(): Promise<SettingsState>;
  save(command: SaveCommand): Promise<SaveResult>;
}

export const NOT_WIRED_SETTINGS: SettingsSource = {
  read: () => Promise.resolve({ kind: 'not-wired', reason: NOT_WIRED_SETTINGS_REASON }),
  save: () => Promise.resolve({ kind: 'not-wired' }),
};
