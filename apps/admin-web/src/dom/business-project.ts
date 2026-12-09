import { BusinessApi, BusinessApiError, BusinessReports } from '../core/business-api.js';
import { formatDateTime, formatMoney, formatNumber, h } from './dom.js';

type WorkItem = { number: number; title: string; owners: string[]; milestone: string | null; due: string | null };
type WorkList = { count: number; items: WorkItem[] };
export interface ProjectGitHubData {
  snapshot: { updated_at: string; issues: WorkList; pulls: WorkList } | null;
  stale: boolean;
}

const repo = 'https://github.com/trungtn87/11ship';

function sourceLink(path: string, label: string) {
  return h('a', { href: repo + path, target: '_blank', rel: 'noopener noreferrer' }, label);
}

function section(title: string, ...content: HTMLElement[]) {
  return h('section', { class: 'project-panel' }, h('h3', {}, title), ...content);
}

const campaigns = [
  ['Ngày 1–7', 'Chọn khu vực thử nghiệm', 'Vận hành + Marketing', 'Gặp chủ quán, ghi nhận nhu cầu giao và chọn một cụm có shipper phục vụ.', 'Số quán đồng ý thử / số quán đã gặp.'],
  ['Ngày 8–14', 'Đưa quán lên 11Food', 'Đối tác quán', 'Hướng dẫn đăng thực đơn và đặt mã QR tại quầy của quán tham gia.', 'Quán có đơn đầu tiên / quán đã hướng dẫn.'],
  ['Ngày 15–21', 'Thu hút khách quanh quán', 'Marketing', 'Thử hai nội dung trong nhóm cộng đồng địa phương. Gắn mã nguồn riêng cho từng nội dung.', 'Khách có đơn đầu theo nguồn và chi phí trên mỗi khách.'],
  ['Ngày 22–30', 'Đo tỷ lệ khách quay lại', 'Marketing + Vận hành', 'Tổng hợp phản hồi của quán và so sánh hai nhóm khách sau tuần đầu.', 'Khách đặt lại trong 7 ngày / khách đủ 7 ngày theo dõi.'],
] as const;

function marketing() {
  const phases = h('ol', { class: 'project-phases' });
  for (const [window, title, owner, action, metric] of campaigns) {
    phases.append(h('li', {}, h('span', { class: 'project-day' }, window), h('h4', {}, title),
      h('small', {}, owner), h('p', {}, action), h('p', { class: 'project-measure' }, h('b', {}, 'Đo lường · '), metric)));
  }
  return section('Kế hoạch marketing 30 ngày',
    h('p', { class: 'project-note' }, 'Đề xuất cho một khu vực thí điểm. Ngày 1 tính từ khi Owner duyệt khu vực, người phụ trách và ngân sách.'),
    phases, h('p', { class: 'project-foot' }, 'Phụ trách marketing ghi chi phí và nguồn khách theo chiến dịch. Đối chiếu đơn theo quán mỗi tuần trước khi đề xuất tăng ngân sách.'));
}

function operatingModel() {
  const list = h('dl', { class: 'project-rhythm' });
  for (const [cadence, title, outcome] of [
    ['Hằng ngày', 'Điều phối vận hành', 'Đối chiếu giao dịch, quán và shipper. Ghi sự cố vào issue, giao một người xử lý và hẹn lần cập nhật tiếp theo.'],
    ['Hằng tuần', 'Rà soát công việc', 'Lead cùng kỹ thuật và marketing rà việc tồn, người phụ trách, mốc bàn giao và kết quả thí điểm.'],
    ['Hằng tháng', 'Quyết định của Owner', 'Đối chiếu chi phí với khách đặt lại. Chốt chiến dịch tiếp tục, điều chỉnh hoặc dừng và ngân sách kỳ sau.'],
  ]) list.append(h('dt', {}, h('span', {}, cadence), title), h('dd', {}, outcome));
  return section('Nhịp điều hành đề xuất', list, h('p', { class: 'project-foot' }, 'Lead điều phối phạm vi và tổng hợp rủi ro. Người triển khai cập nhật bằng chứng trên PR. Owner duyệt nghiệm thu và phát hành.'));
}

function metric(label: string, value: string, note: string) {
  return h('div', {}, h('dt', {}, label), h('dd', {}, h('strong', {}, value), h('small', {}, note)));
}

function reportPanel(report: BusinessReports) {
  const t = report.trade;
  const prev = report.previous_trade.transactions;
  return h('div', {}, h('p', { class: 'project-source' }, 'PostgreSQL · ' + [report.period.from_day, report.period.to_day].map(day => day.split('-').reverse().join('/')).join(' → ')),
    h('dl', { class: 'project-metrics' },
      metric('Giao dịch tạo mới', formatNumber(t.transactions), 'Kỳ trước cùng thời lượng · ' + formatNumber(prev)),
      metric('Giá trị tiền hàng', formatMoney(t.goods_vnd), 'Tính cả giao dịch đã hủy'),
      metric('Quán đã kích hoạt', formatNumber(t.active_shops), 'Trên ' + formatNumber(t.shops) + ' quán hiện có'),
      metric('Shipper đang online', formatNumber(t.online_shippers), 'Trên ' + formatNumber(t.shippers) + ' shipper hiện có')),
    h('small', { class: 'project-source' }, 'Số liệu lúc ' + formatDateTime(report.generated_at) + ' · giờ Việt Nam'));
}

function workList(kind: 'issues' | 'pull', label: string, list: WorkList) {
  const rows = h('ul', { class: 'project-items' });
  for (const item of list.items) {
    const owners = item.owners.length ? item.owners.join(', ') : 'Chưa giao người phụ trách';
    const milestone = item.milestone ? ' · ' + item.milestone : '';
    const due = item.due ? ' · Hạn mốc ' + item.due.slice(0, 10) : '';
    rows.append(h('li', {}, sourceLink('/' + kind + '/' + item.number, '#' + item.number + ' · ' + item.title),
      h('small', {}, owners + milestone + due)));
  }
  return h('div', { class: 'project-work' }, h('h4', {}, label, h('span', {}, formatNumber(list.count))),
    list.items.length ? rows : h('p', { class: 'project-note' }, 'Hiện không có mục đang mở.'),
    sourceLink(kind === 'issues' ? '/issues' : '/pulls', 'Xem tất cả trên GitHub ↗'));
}

function repositoryPanel(data: ProjectGitHubData) {
  const s = data.snapshot;
  if (!s) return h('p', { role: 'status' }, 'GitHub tạm thời chưa trả dữ liệu. ', sourceLink('', 'Mở kho dự án ↗'));
  return h('div', {}, h('p', { class: 'project-note' },
    (data.stale ? 'GitHub chưa cập nhật được. Bản gần nhất lúc ' : 'Đồng bộ lúc ') + formatDateTime(s.updated_at) + ' · tối đa 4 mục mới cập nhật mỗi nhóm.'),
    workList('issues', 'Issue đang mở', s.issues), workList('pull', 'PR đang mở', s.pulls));
}

function loadMessage(source: string, error: unknown) {
  return h('p', { role: 'status' }, error instanceof BusinessApiError && error.status === 403
    ? 'Tài khoản cần quyền Báo cáo để xem ' + source + '.'
    : 'Chưa tải được ' + source + '. Dùng Làm mới để thử lại.');
}

export class BusinessProject {
  private readonly operations = h('div', {}, h('p', { role: 'status' }, 'Đang tải báo cáo PostgreSQL…'));
  private readonly github = h('div', {}, h('p', { role: 'status' }, 'Đang tải công việc từ GitHub…'));
  readonly root = h('div', { class: 'project-overview' },
    h('section', { class: 'project-hero' }, h('div', { class: 'project-title' },
      h('h2', {}, 'Tổng quan dự án'), h('span', {}, '7 ngày gần nhất')), this.operations),
    h('div', { class: 'project-columns' }, section('Tiến độ dự án', this.github), operatingModel()), marketing());

  async refresh(api: BusinessApi, current: () => boolean) {
    const update = async (target: HTMLElement, source: string, result: Promise<HTMLElement>) => {
      let next: HTMLElement;
      try { next = await result; } catch (error) { next = loadMessage(source, error); }
      if (current() && !target.firstElementChild?.isEqualNode(next)) target.replaceChildren(next);
    };
    await Promise.all([
      update(this.operations, 'báo cáo vận hành', api.call<BusinessReports>('/v1/admin/business/reports?range=7d').then(reportPanel)),
      update(this.github, 'tiến độ GitHub', api.call<ProjectGitHubData>('/v1/admin/business/project/github').then(repositoryPanel)),
    ]);
  }
}
