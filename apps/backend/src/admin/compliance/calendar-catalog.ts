import { Cycle, Formula, Rule } from './calendar-engine';
import { FINANCE, HR } from './compliance-validation';
import { cite } from './calendar-sources';

const tax = 'Thuế và kế toán';
const people = 'Lao động và BHXH';
const platform = 'Thương mại điện tử';
const business = 'Quản trị nội bộ';
const same: Formula = { kind: 'DAYS', offset: 0 };
const quarter: Formula = { kind: 'MONTH_END', offset: 1 };
const month: Formula = { kind: 'BY', month: 1, day: 20 };
const annual: Formula = { kind: 'MONTH_END', offset: 3 };
const ninety: Formula = { kind: 'DAYS', offset: 90 };
const before = (day: number, offset = 1) => ({ kind: 'BEFORE' as const, month: offset, day });
const filing = (article: string) => [cite('filing', 'Điều ' + article), cite('tax', 'Điều 10')];
const pay = [HR, FINANCE];
const insurance = [cite('insurance', 'Điều 2, 28'), cite('social', 'Điều 2 · Đối tượng áp dụng')];
const contract = [cite('contract', 'Điều 3 · Nội dung hợp đồng')];
const ecommerce = [cite('commerce', 'Điều 15, 17')];

function rule(code: string, title: string, group: string, cycle: Cycle, formula: Formula, condition: string,
  sources: Rule['sources'], guidance: string, options: Partial<Rule> = {}): Rule {
  const internal = !sources.length;
  return {
    code, title, group, cycle, formula, condition, sources, guidance,
    type: internal ? 'INTERNAL' : 'CONDITIONAL', verified: internal,
    effective: internal ? '2021-01-01' : '2027-01-01', expires: null, version: 1,
    transition: internal ? 'Theo hồ sơ nội bộ' : 'Đối chiếu hiệu lực, sửa đổi và kỳ đầu trước khi áp dụng',
    grants: group === tax ? [FINANCE] : group === people ? [HR] : [],
    assignee: group === tax ? 'Kế toán' : 'Chủ sở hữu',
    form: internal ? 'Hồ sơ nội bộ' : 'Cần đối chiếu biểu mẫu',
    recipient: internal ? 'Chủ sở hữu' : group === tax ? 'Cơ quan thuế quản lý' : 'Cần xác nhận nơi nhận',
    channel: internal ? 'Nội bộ' : 'Xác nhận theo thủ tục',
    checklist: internal ? ['Kiểm tra hồ sơ', 'Lưu kết quả'] : ['Đối chiếu điều kiện', 'Chuẩn bị hồ sơ', 'Lưu chứng từ'],
    proof: !internal, payment: false, lead: 0, roll: false, holidays: [], working: [], extensions: [],
    reminders: [30, 14, 7, 3, 1, 0, -1], ...options,
  };
}

export const CATALOG: Rule[] = [
  rule('capital', 'Góp vốn điều lệ', business, 'ONCE', ninety, 'standard_contribution',
    [cite('company', 'Khoản 2 Điều 75 · Hạn góp vốn'), cite('registration', 'Phụ lục I, Mẫu 2 · Đối chiếu vốn đăng ký')], 'Tính từ ngày cấp giấy chứng nhận cho TNHH một thành viên. Rà riêng thời gian vận chuyển, nhập khẩu hoặc chuyển quyền sở hữu tài sản.', {
      verified: true, type: 'LEGAL', grants: [FINANCE], effective: '2021-01-01', form: 'Chứng từ góp vốn',
      checklist: ['Kiểm tra tài sản cam kết', 'Đối chiếu vốn đã góp', 'Lưu bằng chứng góp đủ vốn'],
      recipient: 'Công ty', channel: 'Theo loại tài sản góp vốn',
    }),
  rule('vat_month', 'Khai GTGT tháng', tax, 'MONTH', month, 'vat', filing('19'), 'Đối chiếu hóa đơn, phương pháp tính và diện khai tháng.'),
  rule('vat_quarter', 'Khai GTGT quý', tax, 'QUARTER', quarter, 'vat', filing('19'), 'Xác nhận đủ điều kiện và lựa chọn khai quý.'),
  rule('pit', 'Khai TNCN từ tiền lương', tax, 'QUARTER', quarter, 'pays_wages', filing('22'), 'Rà khấu trừ và ngoại lệ kỳ cuối.', { grants: pay }),
  rule('cit_advance', 'Tạm nộp TNDN', tax, 'QUARTER', quarter, 'cit', [cite('tax', 'Điều 24'), cite('filing', 'Điều 21 · Hồ sơ khai TNDN')],
    'Kiểm tra phương pháp và số tạm nộp, lưu bảng tính.', { payment: true }),
  rule('cit', 'Quyết toán TNDN', tax, 'YEAR', annual, 'cit', filing('21'), 'Chốt kỳ thuế riêng, đối chiếu ưu đãi và số đã tạm nộp.', { form: '03/TNDN · cần xác minh' }),
  rule('pit_final', 'Quyết toán TNCN', tax, 'YEAR', annual, 'pays_wages', filing('22'), 'Rà tiền lương cả năm kể cả khi không khấu trừ và lưu ủy quyền.', { grants: pay, form: '05/QTT-TNCN · cần xác minh' }),
  rule('statements', 'Báo cáo tài chính năm', tax, 'YEAR', ninety, 'financial', [cite('acc', 'Khoản 3 Điều 29'), cite('micro', 'Điều 10, khoản 1 Điều 12')],
    'Kiểm tra chế độ kế toán, trường hợp phải nộp và kỳ đầu.', { form: 'B01-DNSN, B02-DNSN · nếu áp dụng', transition: 'Kiểm tra kỳ bắt đầu từ 01/07/2026 và điều kiện doanh nghiệp siêu nhỏ.' }),
  rule('invoices', 'Hóa đơn điện tử', tax, 'EVENT', same, 'review', [cite('invoice', 'Điều 4')], 'Đối chiếu ký hiệu, mẫu và điều kiện sử dụng.'),
  rule('inventory', 'Kiểm kê cuối năm', tax, 'YEAR', same, 'financial', [cite('acc', 'Điều 40'), cite('micro', 'Điều 10 · Báo cáo tài chính')], 'Lập biên bản và xử lý chênh lệch trước khi lập báo cáo.'),
  rule('incentive', 'Rà ưu đãi doanh nghiệp mới', tax, 'ONCE', same, 'review', [cite('sme', 'Điều 4'), cite('incentive', 'Điều 10'), cite('filing', 'Điều 21 · Khai TNDN')], 'Kiểm tra tiêu chí và thời điểm áp dụng từng chính sách.'),
  rule('other_tax', 'Rà nghĩa vụ thuế khác', tax, 'EVENT', same, 'review', [cite('tax', 'Điều 10')], 'Xác định sắc thuế và thông tư theo giao dịch thực tế.'),
  rule('labor', 'Tình hình sử dụng lao động', people, 'HALF', before(5, 0), 'employs_workers', [cite('labor', 'Khoản 2 Điều 4')], 'Đối chiếu biến động và cơ quan nhận tại địa phương.', { form: '01/PLI' }),
  rule('accident', 'Báo cáo tai nạn lao động', people, 'HALF', { ...before(10), juneDay: 5 }, 'employs_workers', [cite('accident', 'Khoản 1 Điều 24 · Phụ lục XII')], 'Kiểm tra cả kỳ không có tai nạn và nghĩa vụ khai báo ngay.'),
  rule('safety', 'An toàn, vệ sinh lao động', people, 'YEAR', before(10), 'employs_workers', [cite('safety', 'Điều 10 · Phụ lục II')], 'Tổng hợp huấn luyện, kiểm tra và chi phí.'),
  rule('health', 'Y tế lao động', people, 'YEAR', before(15), 'employs_workers', [cite('health', 'Khoản 2 Điều 17, Điều 19–20')], 'Tổng hợp hồ sơ quản lý sức khỏe.', {
    form: 'Mẫu 01 Phụ lục VII', recipient: 'Cơ quan chuyên môn về y tế cấp tỉnh', effective: '2027-01-15', transition: 'Kiểm tra hồ sơ lập trước 15/01/2027.',
  }),
  rule('insurance', 'Đăng ký và thay đổi BHXH', people, 'EVENT', same, 'employs_workers', insurance, 'Kiểm tra diện tham gia và thời điểm tăng giảm.'),
  rule('manager', 'BHXH của người quản lý', people, 'ONCE', same, 'always', [cite('insurance', 'Điểm n khoản 1 Điều 2'), cite('social', 'Điều 2 · Phạm vi đối tượng')],
    'Rà cả người quản lý không hưởng lương và tình trạng tham gia nơi khác.'),
  rule('contracts', 'Hợp đồng lao động', people, 'EVENT', same, 'employs_workers', contract, 'Rà điều khoản công việc, thời gian và lương.'),
  rule('payroll', 'Hồ sơ tiền lương', people, 'MONTH', same, 'pays_wages', [...contract, cite('filing', 'Điều 22 · Khai TNCN')], 'Đối chiếu hợp đồng, bảng công, bảng lương và thuế.', { grants: pay }),
  ...['food', 'ship'].flatMap((id) => {
    const name = id === 'food' ? '11Food' : '11Ship';
    const condition = id + '_intermediary';
    return [
      rule(id + '_registration', name + ' · Đăng ký hoặc thông báo', platform, 'EVENT', same, 'review', [cite('commerce', 'Điều 14')], 'Phân loại nền tảng và kiểm tra thủ tục trước khi vận hành.'),
      rule(id + '_report', name + ' · Báo cáo TMĐT', platform, 'YEAR', before(15, 2), condition, [cite('online', 'Điều 22')], 'Xác minh loại nền tảng và kỳ báo cáo.', { form: 'Mẫu 09 Phụ lục II · cần xác minh', channel: 'Trực tuyến' }),
      rule(id + '_request', name + ' · Cung cấp thông tin', platform, 'REQUEST', { kind: 'WORKDAYS', offset: 10 }, condition, [cite('tax', 'Khoản 7–8 Điều 60')], 'Đối chiếu yêu cầu bằng văn bản, ngoại lệ và ngày nghỉ.', { grants: [FINANCE] }),
      rule(id + '_tax', name + ' · Thuế thay đối tác', platform, 'MONTH', month, id + '_withholding', [cite('filing', 'Điều 33'), cite('tax', 'Điều 43–45')], 'Rà chức năng đặt hàng, thanh toán và đối tác thuộc diện.', { grants: [FINANCE], payment: true }),
      ...Object.entries({ partners: 'Hồ sơ đối tác', terms: 'Quy chế hoạt động', privacy: 'Chính sách bảo vệ dữ liệu', complaint: 'Xử lý khiếu nại' }).map(([key, title]) =>
        rule(id + '_' + key, name + ' · ' + title, platform, 'EVENT', same, condition, ecommerce, 'Rà trách nhiệm chủ quản và hồ sơ theo từng nền tảng.')),
    ];
  }),
  ...Object.entries({ signature: 'Gia hạn chữ ký số', domain: 'Gia hạn tên miền', contract: 'Gia hạn hợp đồng', permit: 'Theo dõi giấy phép' })
    .map(([code, title]) => rule(code, title, business, 'EXPIRY', same, code + '_expires', [], 'Kiểm tra ngày hết hạn và lưu kết quả gia hạn.')),
  rule('decision', 'Quyết định chủ sở hữu', business, 'EVENT', same, 'always', [], 'Lưu quyết định và theo dõi thực hiện.'),
  rule('assets', 'Kiểm kê tài sản nội bộ', business, 'EVENT', same, 'always', [], 'Đối chiếu tài sản với sổ theo dõi.', { grants: [FINANCE] }),
  rule('mail', 'Công văn đến và đi', business, 'EVENT', same, 'always', [], 'Ghi nhận đầu mối và hạn xử lý.'),
];
