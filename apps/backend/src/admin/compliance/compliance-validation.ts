import { AppError } from '../../platform/common/app-errors';

export const STATUSES = ['PLANNED', 'REGISTRATION_SUBMITTED', 'REGISTERED', 'ACTIVE', 'SUSPENDED', 'DISSOLVED'];
export const FINANCE = 'compliance.finance.read';
export const HR = 'compliance.hr.read';

interface Field {
  key: string;
  group: string;
  label: string;
  kind: 'text' | 'money' | 'count' | 'date' | 'tax_id' | 'choice';
  grant?: string;
}

function field(key: string, group: string, label: string, kind: Field['kind'] = 'text', grant?: string): Field {
  return { key, group, label, kind, grant };
}

const IDENTITY = 'Đăng ký doanh nghiệp';
const PEOPLE = 'Chủ sở hữu và điều hành';
const ACCOUNTING = 'Vốn, thuế và kế toán';
const WORK = 'Nhân sự và bảo hiểm';
const DIGITAL = 'Hồ sơ điện tử';
export const FIELDS = [
  field('name', IDENTITY, 'Tên doanh nghiệp'),
  field('short_name', IDENTITY, 'Tên viết tắt'),
  field('english_name', IDENTITY, 'Tên tiếng Anh'),
  field('legal_form', IDENTITY, 'Loại hình doanh nghiệp'),
  field('tax_id', IDENTITY, 'Mã số doanh nghiệp / MST', 'tax_id'),
  field('registered_on', IDENTITY, 'Ngày đăng ký', 'date'),
  field('address', IDENTITY, 'Địa chỉ trụ sở'),
  field('activities', IDENTITY, 'Ngành nghề kinh doanh'),
  field('locality', IDENTITY, 'Tỉnh, thành phố'),
  field('primary_activity', IDENTITY, 'Ngành chính'),
  field('branches', IDENTITY, 'Đơn vị phụ thuộc'),
  field('filing_reference', IDENTITY, 'Mã hồ sơ đăng ký'),
  field('submitted_on', IDENTITY, 'Ngày nộp hồ sơ', 'date'),
  field('certificate_reference', IDENTITY, 'Tham chiếu giấy chứng nhận'),
  field('owner_type', PEOPLE, 'Loại chủ sở hữu (cá nhân hoặc tổ chức)'),
  field('owner', PEOPLE, 'Chủ sở hữu'),
  field('representative', PEOPLE, 'Người đại diện pháp luật'),
  field('director', PEOPLE, 'Giám đốc'),
  field('charter_capital', ACCOUNTING, 'Vốn điều lệ (đồng)', 'money', FINANCE),
  field('paid_capital', ACCOUNTING, 'Vốn thực góp (đồng)', 'money', FINANCE),
  field('tax_office', ACCOUNTING, 'Cơ quan thuế quản lý', 'text', FINANCE),
  field('accounting_period', ACCOUNTING, 'Kỳ kế toán', 'text', FINANCE),
  field('first_period_start', ACCOUNTING, 'Ngày bắt đầu kỳ kế toán đầu tiên', 'date', FINANCE),
  field('first_period_end', ACCOUNTING, 'Ngày kết thúc kỳ kế toán đầu tiên', 'date', FINANCE),
  field('filing_cycle', ACCOUNTING, 'Kỳ khai thuế GTGT', 'text', FINANCE),
  field('vat_method', ACCOUNTING, 'Phương pháp tính thuế GTGT', 'text', FINANCE),
  field('cit_method', ACCOUNTING, 'Phương pháp tính thuế TNDN', 'text', FINANCE),
  field('accounting_regime', ACCOUNTING, 'Chế độ kế toán', 'text', FINANCE),
  field('accountant', ACCOUNTING, 'Đơn vị kế toán thuê ngoài', 'text', FINANCE),
  field('pays_wages', WORK, 'Có trả lương, tiền công', 'choice', HR),
  field('employs_workers', WORK, 'Có sử dụng lao động', 'choice', HR),
  field('employees', WORK, 'Số lượng nhân viên', 'count', HR),
  field('social_insurance', WORK, 'Tình trạng tham gia BHXH', 'text', HR),
  field('standard_contribution', ACCOUNTING, 'TNHH một thành viên góp vốn theo hạn thông thường, không có thời gian loại trừ', 'choice', FINANCE),
  field('signature', DIGITAL, 'Nhà cung cấp chữ ký số'),
  field('signature_expires', DIGITAL, 'Ngày hết hạn chữ ký số', 'date'),
  field('domain_expires', DIGITAL, 'Ngày hết hạn tên miền', 'date'),
  field('contract_expires', DIGITAL, 'Ngày hết hạn hợp đồng', 'date'),
  field('permit_expires', DIGITAL, 'Ngày hết hạn giấy phép', 'date'),
  field('invoices', DIGITAL, 'Hóa đơn điện tử', 'text', FINANCE),
  ...['food', 'ship'].flatMap((code) => {
    const group = code === 'food' ? 'Nền tảng 11Food' : 'Nền tảng 11Ship';
    return [
      field(code + '_code', group, 'Mã nền tảng'),
      field(code + '_operator', group, 'Chủ quản'),
      field(code + '_domain', group, 'Tên miền'),
      field(code + '_opened_on', group, 'Ngày hoạt động', 'date'),
      field(code + '_registration', group, 'Hồ sơ đăng ký TMĐT'),
      field(code + '_intermediary', group, 'Chủ quản nền tảng trung gian', 'choice'),
      field(code + '_partners', group, 'Loại đối tác'),
      field(code + '_cash_flow', group, 'Dòng tiền và thu hộ', 'text', FINANCE),
      field(code + '_withholding', group, 'Đủ điều kiện khấu trừ thay đối tác', 'choice', FINANCE),
    ];
  }),
];

export const BEFORE = {
  name: 'Chọn tên doanh nghiệp',
  address: 'Xác định địa chỉ trụ sở',
  capital: 'Xác định vốn điều lệ',
  activities: 'Xác định ngành nghề',
  charter: 'Chuẩn bị điều lệ',
  application: 'Lập giấy đề nghị đăng ký doanh nghiệp',
  owner: 'Chuẩn bị hồ sơ chủ sở hữu',
  beneficiaries: 'Rà soát danh sách chủ sở hữu hưởng lợi nếu thuộc diện',
  submit: 'Nộp hồ sơ đăng ký',
  result: 'Theo dõi kết quả',
  supplement: 'Kiểm tra yêu cầu bổ sung và hoàn thiện hồ sơ nếu cần',
  certificate: 'Nhận giấy chứng nhận đăng ký doanh nghiệp',
};
export const AFTER = {
  contribution: 'Theo dõi thời hạn góp vốn',
  bank: 'Thiết lập tài khoản ngân hàng',
  signature: 'Thiết lập chữ ký số',
  tax: 'Thiết lập thuế điện tử',
  invoice: 'Thiết lập hóa đơn điện tử',
  accounting: 'Xác định chế độ kế toán',
  insurance: 'Rà soát BHXH của người quản lý và người lao động',
  ecommerce: 'Rà soát hồ sơ thương mại điện tử',
  contracts: 'Chuẩn bị hợp đồng quán và tài xế',
  conditions: 'Rà soát điều kiện kinh doanh liên quan',
};

export function planning(status: string): boolean {
  return status === 'PLANNED' || status === 'REGISTRATION_SUBMITTED';
}

function invalid(): never {
  throw new AppError('ADMIN_INPUT_INVALID');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function normalize(definition: Field, raw: unknown): string {
  if (typeof raw !== 'string' || /[\p{Cc}\p{Cf}]/u.test(raw)) return invalid();
  const value = raw.trim().normalize('NFC');
  if (value.length > 500 || /-----BEGIN .*PRIVATE KEY-----/i.test(value)) return invalid();
  if (!value) return '';
  switch (definition.kind) {
    case 'choice': return ['YES', 'NO'].includes(value) ? value : invalid();
    case 'money': return /^(0|[1-9]\d{0,29})$/.test(value) ? value : invalid();
    case 'count': return /^(0|[1-9]\d{0,8})$/.test(value) ? value : invalid();
    case 'tax_id': return /^\d{10}$/.test(value) ? value : invalid();
    case 'date':
      return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().startsWith(value) ? value : invalid();
    case 'text': return value;
  }
}

export function parseChange(raw: unknown) {
  const body = object(raw);
  const version = body.expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 || version >= 2147483647) return invalid();
  if (Object.keys(body).length !== 3) return invalid();
  if (typeof body.item === 'string' && typeof body.done === 'boolean' &&
      (Object.hasOwn(BEFORE, body.item) || Object.hasOwn(AFTER, body.item))) {
    return { kind: 'check' as const, version, item: body.item, done: body.done };
  }
  if (typeof body.status !== 'string' || !STATUSES.includes(body.status)) return invalid();
  const patch: Record<string, string> = {};
  for (const [key, value] of Object.entries(object(body.profile))) {
    const definition = FIELDS.find((entry) => entry.key === key);
    if (!definition) return invalid();
    patch[key] = normalize(definition, value);
  }
  return { kind: 'edit' as const, version, status: body.status, patch };
}

export type Change = ReturnType<typeof parseChange>;
export interface Snapshot {
  version: number;
  status: string;
  profile: Record<string, string>;
  completed: string[];
  effective_at: string | null;
}

export function applyChange(current: Snapshot, change: Change, today: string) {
  if (current.version !== change.version) throw new AppError('VERSION_CONFLICT');
  const next = { ...current, version: current.version + 1 };
  if (change.kind === 'check') {
    if (planning(current.status) && Object.hasOwn(AFTER, change.item)) return invalid();
    const items = new Set(current.completed);
    if (change.done) items.add(change.item);
    else items.delete(change.item);
    return { ...next, completed: [...items] };
  }
  const profile = { ...current.profile };
  for (const [key, value] of Object.entries(change.patch)) {
    if (value) profile[key] = value;
    else delete profile[key];
  }
  if (planning(change.status) ? !!profile.registered_on : !profile.registered_on || profile.registered_on > today) return invalid();
  if (profile.first_period_start && profile.first_period_end && profile.first_period_start > profile.first_period_end) return invalid();
  if (profile.submitted_on && profile.submitted_on > (profile.registered_on || today)) return invalid();
  return { ...next, status: change.status, profile };
}
