import { FinanceOutcome, FinanceRead } from './finance-admin.js';

export const EINVOICE_FILTERS = ['ATTENTION', 'PENDING', 'SENDING', 'ISSUED', 'FAILED', 'RECORDED'] as const;
export type EinvoiceFilter = (typeof EINVOICE_FILTERS)[number];
export const EINVOICE_FILTER_LABEL: Record<EinvoiceFilter, string> = {
  ATTENTION: 'Cần xử lý',
  PENDING: 'Chờ xuất',
  SENDING: 'Đang gửi SePay',
  ISSUED: 'Đã xuất',
  FAILED: 'Bị từ chối',
  RECORDED: 'Đã ghi tay',
};
export const EINVOICE_KINDS = ['shipper', 'shop'] as const;
export type EinvoiceKind = (typeof EINVOICE_KINDS)[number];
export const EINVOICE_KIND_LABEL: Record<EinvoiceKind, string> = { shipper: 'Shipper', shop: 'Quán' };
export const EINVOICE_PAGE_SIZE = 20;

export interface EinvoiceQuery {
  readonly status?: EinvoiceFilter;
  readonly kind?: EinvoiceKind;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
}

export type EinvoiceBuyerType = 'consumer' | 'personal' | 'company';
export const BUYER_LABEL: Record<EinvoiceBuyerType, string> = { consumer: 'Người tiêu dùng', personal: 'Cá nhân', company: 'Doanh nghiệp' };

export interface EinvoiceRow {
  readonly topupId: string;
  readonly kind: EinvoiceKind;
  readonly ownerName: string | null;
  readonly amountVnd: number;
  readonly paidAt: string;
  readonly state: string;
  readonly invoiceNumber: string | null;
  readonly pdfUrl: string | null;
  readonly errorCode: string | null;
  readonly buyerType: EinvoiceBuyerType;
}

export interface EinvoiceBuyerDetail {
  readonly type: 'personal' | 'company';
  readonly name: string;
  readonly address: string;
  readonly emailMasked: string | null;
  readonly nationalIdMasked: string | null;
  readonly taxCode: string | null;
}

export interface EinvoiceDetail extends EinvoiceRow {
  readonly attempts: number;
  readonly sentAt: string | null;
  readonly updatedAt: string;
  readonly trackingCode: string | null;
  readonly invoiceSeries: string | null;
  readonly invoiceDate: string | null;
  readonly manualNote: string | null;
  readonly buyer: EinvoiceBuyerDetail | null;
}

export interface EinvoicePage {
  readonly items: readonly EinvoiceRow[];
  readonly nextCursor: string | null;
  readonly environment: string | null;
  readonly attentionCount: number;
}

export interface EinvoiceCheckReport {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly environment: string | null;
  readonly accountActive: boolean | null;
  readonly taxApprovedDate: string | null;
  readonly invoiceSeries: string | null;
  readonly quotaRemaining: number | null;
}

export type EinvoiceActionOutcome = Exclude<FinanceOutcome, { kind: 'ok' }> | { readonly kind: 'ok'; readonly result: string | null };

export interface RecheckCommand {
  readonly key: string;
  readonly topupId: string;
  readonly reason: string;
}
export interface ResendCommand extends RecheckCommand {
  readonly asConsumer: boolean;
}
export interface RecordCommand extends RecheckCommand {
  readonly kind: EinvoiceKind;
  readonly invoiceSeries: string;
  readonly invoiceNumber: string;
  readonly invoiceDate: string;
  readonly note: string | null;
}

export interface EinvoiceSource {
  list(query: EinvoiceQuery, cursor: string | null): Promise<FinanceRead<EinvoicePage>>;
  detail(topupId: string): Promise<FinanceRead<EinvoiceDetail>>;
  recheck(command: RecheckCommand): Promise<EinvoiceActionOutcome>;
  resend(command: ResendCommand): Promise<EinvoiceActionOutcome>;
  record(command: RecordCommand): Promise<EinvoiceActionOutcome>;
  check(): Promise<FinanceRead<EinvoiceCheckReport>>;
  switchState(): Promise<FinanceRead<boolean>>;
}

export const NOT_WIRED_EINVOICE: EinvoiceSource = {
  list: async () => ({ kind: 'not-wired' }),
  detail: async () => ({ kind: 'not-wired' }),
  recheck: async () => ({ kind: 'not-wired' }),
  resend: async () => ({ kind: 'not-wired' }),
  record: async () => ({ kind: 'not-wired' }),
  check: async () => ({ kind: 'not-wired' }),
  switchState: async () => ({ kind: 'not-wired' }),
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VN_OFFSET_MS = 7 * 3_600_000;

export const vietnamDay = (ms: number): string => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);

export function isRealDay(value: string): boolean {
  const ms = Date.parse(`${value}T00:00:00Z`);
  return DAY_RE.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
}

export type EinvoiceDisplay = 'PENDING' | 'SENDING' | 'ISSUED' | 'FAILED' | 'MANUAL' | 'RECORDED' | 'UNKNOWN';

export function displayState(row: Pick<EinvoiceRow, 'state' | 'paidAt'>, nowMs: number): EinvoiceDisplay {
  switch (row.state) {
    case 'PENDING':
      return vietnamDay(Date.parse(row.paidAt)) < vietnamDay(nowMs) ? 'MANUAL' : 'PENDING';
    case 'SENDING':
    case 'SUBMITTED':
      return 'SENDING';
    case 'ISSUED':
    case 'FAILED':
    case 'MANUAL':
    case 'RECORDED':
      return row.state;
    default:
      return 'UNKNOWN';
  }
}

export const DISPLAY_LABEL: Record<EinvoiceDisplay, string> = {
  PENDING: 'Chờ xuất',
  SENDING: 'Đang gửi SePay',
  ISSUED: 'Đã xuất',
  FAILED: 'Bị từ chối',
  MANUAL: 'Cần xử lý tay',
  RECORDED: 'Đã ghi tay',
  UNKNOWN: 'Chưa rõ trạng thái',
};

const CODE_TEXT: Readonly<Record<string, string>> = {
  ISSUE_DATE_PASSED: 'Đã qua ngày nạp nên hệ thống không tự xuất được nữa. Kiểm tra trên cổng SePay xem đã có hóa đơn chưa; nếu chưa, xuất tay trên SePay rồi ghi hóa đơn làm tay vào đây.',
  RESULT_UNCONFIRMED: 'Chưa biết SePay đã xuất hóa đơn hay chưa. Bấm "Kiểm tra lại"; nếu vẫn không thấy, xuất tay trên SePay rồi ghi hóa đơn làm tay. Không gửi lại để tránh xuất hai hóa đơn.',
  INVOICE_MISMATCH: 'Hóa đơn trên SePay lệch số tiền hoặc mã lần nạp. Đối chiếu trên cổng SePay, xử lý hóa đơn sai rồi ghi hóa đơn làm tay. Không gửi lại để tránh xuất hai hóa đơn.',
  INVOICE_CANCELLED: 'Hóa đơn đã bị hủy trên SePay. Xuất lại trên cổng SePay rồi ghi hóa đơn làm tay.',
  PROVIDER_ACCOUNT_CHANGED: 'Tài khoản SePay đã đổi sau khi lần nạp này được tạo. Kiểm tra trên cổng SePay rồi ghi hóa đơn làm tay.',
  CREATION_FAILED: 'SePay không tạo được hóa đơn. Bấm "Kiểm tra lại"; nếu SePay chưa có hóa đơn và vẫn trong ngày nạp, bấm "Gửi lại".',
  SERIES_NOT_FOUND: 'Chưa có ký hiệu hóa đơn của năm nay trên SePay. Tạo ký hiệu rồi hệ thống sẽ tự gửi tiếp.',
  SERIES_AMBIGUOUS: 'Có nhiều ký hiệu hóa đơn trùng trong năm. Dọn lại ký hiệu trên SePay để chỉ còn một.',
  ACCOUNT_INACTIVE: 'Tài khoản SePay đang không hoạt động. Kiểm tra gói và trạng thái tài khoản trên SePay.',
  BILLING_IS_UNPAID: 'SePay chưa nhận phí dịch vụ hóa đơn. Thanh toán trên SePay rồi hệ thống sẽ tự gửi tiếp.',
  NOT_RECORDED: 'SePay chưa ghi nhận hóa đơn vừa tạo. Hệ thống đang chờ, không cần làm gì.',
  SWITCH_OFF: 'Công tắc tự xuất hóa đơn đang tắt nên hóa đơn chưa được gửi. Bật công tắc ở Cấu hình tập trung, hoặc ghi hóa đơn làm tay nếu đã qua ngày nạp.',
  CLAIM_EXPIRED: 'Lần gửi trước bị gián đoạn. Hệ thống sẽ tự thử lại.',
  QUOTA_EXHAUSTED: 'Hết hạn mức hóa đơn trên SePay. Mua thêm hạn mức rồi hệ thống sẽ tự gửi tiếp.',
};

export function errorText(code: string | null): string | undefined {
  if (code === null) {
    return undefined;
  }
  const known = CODE_TEXT[code];
  if (known !== undefined) {
    return known;
  }
  if (/QUOTA/.test(code)) {
    return CODE_TEXT.QUOTA_EXHAUSTED;
  }
  if (/^(TOKEN_|ACCOUNT_)/.test(code)) {
    return `Không kết nối được SePay (mã ${code}). Hệ thống sẽ tự thử lại; nếu kéo dài, kiểm tra khóa và tài khoản SePay.`;
  }
  return `SePay không nhận hóa đơn này (mã ${code}). Xem thông tin người mua; trong ngày nạp có thể "Gửi lại" để xuất cho người tiêu dùng, hoặc xuất tay trên SePay rồi ghi hóa đơn làm tay.`;
}

export const CHECK_REASON_TEXT: Readonly<Record<string, string>> = {
  ACCOUNT_INACTIVE: 'Tài khoản SePay không hoạt động.',
  TAX_APPROVAL_UNKNOWN: 'Chưa có ngày cơ quan thuế chấp thuận trên SePay.',
  TAX_APPROVAL_PENDING: 'Cơ quan thuế chưa chấp thuận; chưa đến ngày được xuất hóa đơn.',
  SERIES_NOT_FOUND: 'Chưa có ký hiệu hóa đơn của năm hiện tại.',
  SERIES_AMBIGUOUS: 'Có nhiều ký hiệu hóa đơn trùng trong năm.',
  QUOTA_EXHAUSTED: 'Hết hạn mức hóa đơn.',
};

export function checkReasonText(reason: string | null): string {
  if (reason === null) {
    return 'Chưa đạt, không rõ lý do.';
  }
  const known = CHECK_REASON_TEXT[reason];
  if (known !== undefined) {
    return known;
  }
  if (reason.startsWith('NOT_CONFIGURED_')) {
    return `Máy chủ chưa cấu hình kết nối SePay (${reason.slice('NOT_CONFIGURED_'.length)}). Nhờ kỹ thuật bổ sung cấu hình.`;
  }
  if (reason.startsWith('SEPAY_')) {
    return `Không hỏi được SePay (mã ${reason.slice('SEPAY_'.length)}). Kiểm tra khóa, mạng và tài khoản SePay.`;
  }
  return `Chưa đạt (mã ${reason}).`;
}

export const EINVOICE_MESSAGE: Readonly<Record<string, string>> = {
  EINVOICE_JOB_STATE_CONFLICT: 'Hóa đơn này vừa được xử lý ở nơi khác hoặc không còn ở trạng thái cho phép thao tác. Đã tải lại trạng thái mới nhất.',
  EINVOICE_NUMBER_DUPLICATE: 'Ký hiệu và số hóa đơn này đã được ghi cho một lần nạp khác. Kiểm tra lại số trên hóa đơn.',
  EINVOICE_ALREADY_AT_PROVIDER: 'SePay đã có hóa đơn của lần nạp này nên không gửi lại. Bấm "Kiểm tra lại" để cập nhật số hóa đơn.',
  EINVOICE_PROVIDER_UNREACHABLE: 'Không hỏi được SePay lúc này nên chưa thể gửi lại. Thử lại sau ít phút.',
  EINVOICE_SWITCH_OFF: 'Công tắc tự xuất hóa đơn đang tắt. Bật công tắc ở Cấu hình tập trung trước khi gửi lại.',
  EINVOICE_DAY_PASSED: 'Đã qua ngày nạp nên không gửi lại được. Xuất tay trên SePay rồi ghi hóa đơn làm tay.',
  EINVOICE_JOB_NOT_FOUND: 'Không tìm thấy hóa đơn của lần nạp này.',
  TOPUP_REQUEST_NOT_FOUND: 'Không tìm thấy lần nạp này. Kiểm tra mã lần nạp và loại (Shipper hay Quán).',
  EINVOICE_NOT_READY: 'Kết nối SePay chưa sẵn sàng nên chưa hỏi được SePay. Dùng "Kiểm tra kết nối SePay" để xem lý do.',
  ADMIN_INPUT_INVALID: 'Dữ liệu không hợp lệ. Kiểm tra lại các trường rồi thử lại.',
};
export const EINVOICE_GENERIC_MESSAGE = 'Máy chủ từ chối thao tác. Không có thay đổi nào được ghi.';
export const EINVOICE_RELOAD_CODES: readonly string[] = ['EINVOICE_JOB_STATE_CONFLICT', 'EINVOICE_DAY_PASSED', 'EINVOICE_SWITCH_OFF', 'EINVOICE_ALREADY_AT_PROVIDER'];

export const einvoiceMessage = (code: string): string => EINVOICE_MESSAGE[code] ?? EINVOICE_GENERIC_MESSAGE;

export const RECHECK_RESULT_TEXT: Readonly<Record<string, string>> = {
  ISSUED: 'SePay đã có hóa đơn; đã cập nhật số hóa đơn.',
  NOT_FOUND: 'SePay chưa có hóa đơn cho lần nạp này. Trạng thái giữ nguyên.',
  UNREACHABLE: 'Không hỏi được SePay lúc này. Trạng thái giữ nguyên; thử lại sau.',
  INVOICE_MISMATCH: 'SePay có hóa đơn nhưng lệch số tiền hoặc mã lần nạp; đã chuyển sang cần xử lý tay.',
  INVOICE_CANCELLED: 'Hóa đơn trên SePay đã bị hủy; đã chuyển sang cần xử lý tay.',
};

export function safePdfUrl(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const NO_RESEND: readonly string[] = ['RESULT_UNCONFIRMED', 'INVOICE_MISMATCH', 'INVOICE_CANCELLED', 'PROVIDER_ACCOUNT_CHANGED'];

export function canResend(row: Pick<EinvoiceDetail, 'state' | 'paidAt' | 'errorCode' | 'trackingCode'>, nowMs: number): boolean {
  const code = row.errorCode ?? '';
  return (
    (row.state === 'FAILED' || row.state === 'MANUAL') &&
    !NO_RESEND.includes(code) &&
    (row.trackingCode === null || code === 'CREATION_FAILED') &&
    vietnamDay(Date.parse(row.paidAt)) === vietnamDay(nowMs)
  );
}

export function canRecord(row: Pick<EinvoiceRow, 'state' | 'paidAt'>, nowMs: number): boolean {
  return row.state === 'FAILED' || row.state === 'MANUAL' || displayState(row, nowMs) === 'MANUAL';
}

export function canRecheck(row: Pick<EinvoiceRow, 'state'>): boolean {
  return ['SENDING', 'SUBMITTED', 'FAILED', 'MANUAL'].includes(row.state);
}

export interface RecordDraft {
  readonly topupId: string;
  readonly kind: string;
  readonly series: string;
  readonly number: string;
  readonly date: string;
  readonly note: string;
  readonly reason: string;
}
export interface RecordChecked {
  readonly errors: { topupId?: string; kind?: string; series?: string; number?: string; date?: string; note?: string; reason?: string };
  readonly ready?: Omit<RecordCommand, 'key'>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\p{Cc}\p{Cf}]/u;
export const REASON_MAX = 200;
export const NOTE_MAX = 200;

export function checkReason(value: string): string | undefined {
  const text = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  return text === '' || [...text].length > REASON_MAX || CONTROL.test(text) ? undefined : text;
}

export function checkRecord(draft: RecordDraft, nowMs: number, needsId: boolean): RecordChecked {
  const errors: { topupId?: string; kind?: string; series?: string; number?: string; date?: string; note?: string; reason?: string } = {};
  const topupId = draft.topupId.trim().toLowerCase();
  if (needsId && !UUID_RE.test(topupId)) {
    errors.topupId = 'Nhập đúng mã lần nạp (dạng xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).';
  }
  const kind = draft.kind === 'shipper' || draft.kind === 'shop' ? draft.kind : undefined;
  if (kind === undefined) {
    errors.kind = 'Chọn Shipper hoặc Quán.';
  }
  const series = draft.series.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,16}$/.test(series)) {
    errors.series = 'Ký hiệu gồm chữ và số, tối đa 16 ký tự (ví dụ C26TSE).';
  }
  const number = draft.number.trim();
  if (!/^[0-9]{1,32}$/.test(number) || /^0+$/.test(number)) {
    errors.number = 'Số hóa đơn chỉ gồm chữ số, tối đa 32 ký tự, không phải toàn số 0. Giữ nguyên số 0 ở đầu; 777 và 00000777 là cùng một số.';
  }
  const date = draft.date.trim();
  if (!isRealDay(date) || date > vietnamDay(nowMs)) {
    errors.date = 'Chọn ngày hóa đơn hợp lệ, không ở tương lai.';
  }
  let note: string | null = null;
  if (draft.note.trim() !== '') {
    const text = draft.note.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if ([...text].length > NOTE_MAX || CONTROL.test(text)) {
      errors.note = `Ghi chú tối đa ${NOTE_MAX} ký tự, không có ký tự điều khiển.`;
    } else {
      note = text;
    }
  }
  const reason = checkReason(draft.reason);
  if (reason === undefined) {
    errors.reason = `Nhập lý do (tối đa ${REASON_MAX} ký tự).`;
  }
  if (Object.keys(errors).length > 0 || kind === undefined || reason === undefined) {
    return { errors };
  }
  return { errors, ready: { topupId, reason, kind, invoiceSeries: series, invoiceNumber: number, invoiceDate: date, note } };
}
