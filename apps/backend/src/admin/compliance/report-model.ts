import { createHash } from 'node:crypto';
import { AppError } from '../../platform/common/app-errors';
import { AdminRights } from '../admin-m12/admin-rights';
import { DAY_MS, parseVietnamDay, vietnamDay } from '../admin-m12/vietnam-time';
import { buildCsv, buildXlsx } from '../admin-reports/report-format';
import { FINANCE_PERMISSION_READ, PERMISSION_REPORT_EXPORT, PERMISSION_REPORT_READ } from '../../finance/finance-access/finance-access-constants';
import { FINANCE } from './compliance-validation';
import { invalid } from './calendar-task';

export function mayReport(rights: AdminRights) {
  return rights.canViewApp('SHOP') && rights.canViewApp('DRIVER') &&
    ['compliance.read', FINANCE, FINANCE_PERMISSION_READ, PERMISSION_REPORT_READ].every((key) => rights.has(key));
}

export function mayExport(rights: AdminRights) {
  return mayReport(rights) && rights.has('compliance.export') && rights.has(PERMISSION_REPORT_EXPORT);
}

export function periodInput(query: unknown) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) return invalid();
  const { from, to, ...rest } = query as Record<string, unknown>;
  if (Object.keys(rest).length) return invalid();
  if (from === undefined && to === undefined) return undefined;
  if (typeof from !== 'string' || typeof to !== 'string' || from.length !== 10 || to.length !== 10) return invalid();
  return { from, to };
}

export function reportPeriod(input: ReturnType<typeof periodInput>, now: number) {
  const today = vietnamDay(now);
  const { from, to } = input ?? { from: today.slice(0, 8) + '01', to: today };
  const start = parseVietnamDay(from);
  const end = parseVietnamDay(to);
  if (start === undefined || end === undefined || end < start || end - start >= 366 * DAY_MS || to > today) return invalid();
  return { from, to, start, until: Math.min(now, end + DAY_MS) };
}

export function exportInput(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const { format, fingerprint, ...rest } = raw as Record<string, unknown>;
  const dates = periodInput(rest);
  if (!dates || (format !== 'csv' && format !== 'xlsx') ||
      typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) return invalid();
  return { ...dates, format, fingerprint } as const;
}

function metric(key: string, label: string, value: string | null, unit: string, note: string, check = false) {
  return { key, label, value, unit, note, check: check || value === null };
}

export function sections(v: Record<string, string>) {
  const number = (key: string) => BigInt(v[key]!);
  const count = (key: string, label: string, note: string, flag = false) =>
    metric(key, label, number(key).toString(), 'lượt', note, flag && number(key) > 0n);
  const money = (key: string, label: string, note: string, check = false) =>
    metric(key, label, number(key).toString(), 'VND', note, check);
  const missing = (key: string, label: string, note: string) => metric(key, label, null, 'VND', note);
  const mismatch = number('commission_errors') > 0n || number('assignments') !== number('delivered') || number('unpriced') > 0n;
  const unsettled = number('created') - number('completed') - number('cancelled') - number('failed');
  return [
    { title: 'Hoạt động thương mại điện tử', rows: [
      count('created', 'Đơn tạo trong kỳ', 'Đơn món và yêu cầu giao độc lập. Mỗi chuỗi tìm lại tài xế tính một lần.'),
      count('food', 'Đơn món', 'Theo ngày tạo đơn, không tính lại chuyến giao.'),
      count('direct', 'Quán gọi giao trực tiếp', 'Theo ngày gọi đầu tiên.'),
      count('courier', 'Khách tự gửi hàng', 'Theo ngày gọi đầu tiên.'),
      count('completed', 'Đã hoàn thành', 'Trạng thái hiện tại của nhóm tạo trong kỳ.'),
      count('cancelled', 'Đã hủy', 'Hủy bởi khách, quán hoặc hệ thống.'),
      count('failed', 'Bị từ chối hoặc thất bại', 'Tách khỏi số đơn hủy.'),
      metric('other', 'Trạng thái khác', String(unsettled), 'lượt', 'Gồm đang xử lý và đã dừng tìm tài xế.'),
      metric('refund_count', 'Đơn hoàn tiền cho khách', null, 'lượt', 'Chưa có nguồn xác nhận hoàn tiền theo đơn.'),
      count('complaints', 'Khiếu nại', 'Theo thời điểm tạo khiếu nại.'),
      metric('shops', 'Quán hoạt động', String(number('shops')), 'quán', 'Có đơn món hoặc lượt gọi giao trực tiếp hoàn thành trong kỳ.'),
      metric('drivers', 'Tài xế hoạt động', String(number('drivers')), 'người', 'Có phân công hoàn thành trong kỳ.'),
    ] },
    { title: 'Giá trị giao dịch và phí', rows: [
      money('created_goods', 'Tổng giá trị giao dịch tạo trong kỳ', 'Tiền món và giá trị hàng quán gọi giao lần đầu, gồm đơn hủy như báo cáo kinh doanh. Không tính hàng khách tự gửi.'),
      count('sales_count', 'Đơn món hoàn thành trong kỳ', 'Theo ngày kết thúc, gồm đơn tạo từ kỳ trước.'),
      money('gmv', 'GMV đơn món', 'Tiền món cuối cùng của đơn hoàn thành, cùng cơ sở báo cáo doanh thu quán. Không gồm phí giao.'),
      money('direct_goods', 'Hàng quán gọi giao', 'Giá trị hàng khai báo trên chuyến hoàn thành. Theo dõi riêng ngoài GMV đơn món.'),
      money('declared_goods', 'Hàng khách tự gửi', 'Giá trị khai báo trên chuyến hoàn thành, không xác nhận giao dịch mua bán.'),
      count('delivered', 'Chuyến giao hoàn thành', 'Gồm cả chuyến giao đơn món, theo thời điểm hoàn thành.'),
      money('delivery_fees', 'Phí giao hàng', 'Tổng phí đã biết của chuyến hoàn thành.', number('unpriced') > 0n),
      money('cod', 'Tiền hàng cần thu hộ', 'Theo dữ liệu chuyến hoàn thành, chưa xác nhận thực thu hoặc đã chuyển trả.', number('cod') !== 0n),
      money('shop_accrued', 'Phí nền tảng phát sinh từ quán', 'Theo ngày ghi nhận phí từng đơn. Không cộng lại với phần thu từ ví.'),
      money('shop_collected', 'Phí quán thu từ ví chính', 'Theo ngày quyết toán, có thể bao gồm nợ kỳ trước.'),
      money('shop_promo', 'Phí quán bù bằng ưu đãi', 'Tách khỏi tiền thu từ ví chính.'),
      money('gross', 'Phí giao trên phân công tài xế', 'Theo ngày kết thúc phân công.', mismatch),
      money('debited', 'Chiết khấu đã trừ ví tài xế', 'Bút toán hoa hồng gắn với phân công hoàn thành, không gồm ưu đãi.', mismatch),
      money('promo', 'Ưu đãi tài xế đã sử dụng', 'Phần bù hoa hồng ngoài ví chính.'),
      metric('estimated', 'Thu nhập tài xế ước tính', String(number('gross') - number('debited')), 'VND',
        'Phí giao trừ hoa hồng thực ghi ví theo báo cáo thu nhập. Chưa trừ chi phí riêng.', mismatch),
    ] },
    { title: 'Ví và đối chiếu ngân hàng', rows: [
      count('entries', 'Bút toán ví', 'Theo ngày ghi sổ của cả hai loại ví.'),
      money('credits', 'Tổng ghi tăng', 'Bao gồm nạp và các bút toán điều chỉnh tăng.'),
      money('debits', 'Tổng ghi giảm', 'Bao gồm phí, rút và điều chỉnh giảm.'),
      money('driver_net', 'Biến động ví tài xế', 'Tổng có dấu, không phải số dư cuối kỳ.'),
      money('shop_net', 'Biến động ví quán', 'Tổng có dấu, không phải số dư cuối kỳ.'),
      money('topups', 'Nạp ví', 'Gồm nhiều kênh nạp. Không dùng chênh lệch với SePay để kết luận thiếu tiền.'),
      money('withdrawals', 'Ghi giảm do rút tiền', 'Theo bút toán ví, có thể khác ngày tiền ra ngân hàng.'),
      money('withdrawal_refunds', 'Hoàn rút ví quán', 'Không tính là hoàn tiền cho khách.'),
      count('incoming', 'Thông báo tiền vào SePay', 'Theo ngày giao dịch ngân hàng, có thể nhiều thông báo cho một yêu cầu.'),
      count('matched', 'Yêu cầu nạp khớp', 'Chỉ tính một lần khi tiền vào và nguồn nạp cùng kỳ, số tiền SePay, nguồn nạp và ghi tăng ví khớp.'),
      money('matched_amount', 'Giá trị nạp khớp SePay', 'Chỉ tính yêu cầu đã đối chiếu được trong kỳ.'),
      count('repeated', 'Thông báo cùng yêu cầu', 'Số bản ghi thêm sau lần đầu. Cần rà nếu có giao dịch khác nhau.', true),
      count('unmatched', 'Đã liên kết nhưng chưa khớp', 'Khác kỳ, thiếu nguồn ghi có, trùng nguồn hoặc lệch số tiền.', true),
      count('pending', 'Tiền vào chờ xử lý', 'Chờ xử lý hoặc cần quản trị viên kiểm tra.', true),
      count('ignored', 'Thông báo đã bỏ qua', 'Không cộng vào giá trị nạp khớp.'),
      count('driver_cases', 'Rút ví tài xế chờ đối soát', 'Yêu cầu tạo trong kỳ hiện cần đối soát.', true),
      count('shop_cases', 'Rút ví quán chờ đối soát', 'Yêu cầu tạo trong kỳ hiện cần đối soát.', true),
      count('commission_errors', 'Phân công cần rà soát', 'Thiếu phí hoặc hoa hồng khác tổng tiền trừ ví và ưu đãi.', true),
      count('pending_adjustments', 'Điều chỉnh chờ tài chính', 'Theo ngày tạo điều chỉnh khiếu nại.', true),
      money('driver_refunds', 'Hoàn hoa hồng tài xế', 'Điều chỉnh tạo trong kỳ, hiện đã thực hiện. Không phải hoàn tiền khách.'),
    ] },
    { title: 'Đối chiếu kế toán', rows: [
      money('gmv', 'Doanh thu món của quán', 'Cùng số liệu với GMV đơn món. Chỉ tham chiếu một lần, chưa trừ phí.'),
      missing('revenue', 'Doanh thu công ty', 'Đối chiếu phí, hợp đồng và chứng từ ghi nhận doanh thu. Không lấy GMV hoặc tiền nạp ví.'),
      missing('payable_shop', 'Phải trả quán', 'Cần chứng từ thanh toán và đối chiếu công nợ từng quán.'),
      missing('payable_driver', 'Phải trả tài xế', 'Thu nhập ước tính không xác định công nợ.'),
      missing('withheld', 'Thuế khấu trừ thay', 'Cần xác minh đối tượng và phương pháp áp dụng. Chưa tính thuế.'),
      missing('refunds', 'Hoàn tiền cho khách', 'Cần đối chiếu chứng từ hoàn thực tế, không suy từ trạng thái hủy.'),
    ] },
  ];
}

export function snapshot(from: string, to: string, values: Record<string, string>) {
  const data = { from, to, sections: sections(values) };
  const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { ...data, fingerprint };
}

export function exportFile(report: ReturnType<typeof snapshot>, command: ReturnType<typeof exportInput>, at: string) {
  if (command.fingerprint !== report.fingerprint) throw new AppError('VERSION_CONFLICT');
  const header = ['Nhóm', 'Chỉ tiêu', 'Giá trị', 'Đơn vị', 'Đối chiếu', 'Cơ sở'];
  const info = [['11Ship · Tổng hợp nội bộ', report.from, report.to, 'Asia/Ho_Chi_Minh'], ['Thời điểm xuất (UTC)', at], ['SHA-256 dữ liệu', report.fingerprint]];
  const groups = report.sections.map(({ title, rows }) => ({
    name: title,
    rows: rows.map((row) => [title, row.label, row.value === null ? '' :
      row.value.length <= 15 ? Number(row.value) : row.value, row.unit, row.check ? 'Cần đối chiếu' : '', row.note]),
  }));
  const bytes = command.format === 'csv' ? buildCsv([...info, header, ...groups.flatMap((g) => g.rows)])
    : buildXlsx(groups.map(({ name, rows }) => ({ name, rows: [...info, header, ...rows] })));
  return bytes.toString('base64');
}
