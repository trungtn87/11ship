import { h } from './dom.js';

export function section(title: string, ...content: HTMLElement[]) {
  return h('section', { class: 'project-panel' }, h('h3', {}, title), ...content);
}

const campaigns = [
  ['Ngày 1–7', 'Chọn khu vực thử nghiệm', 'Vận hành + Marketing', 'Gặp chủ quán, ghi nhận nhu cầu giao và chọn một cụm có shipper phục vụ.', 'Số quán đồng ý thử / số quán đã gặp.'],
  ['Ngày 8–14', 'Đưa quán lên 11Food', 'Đối tác quán', 'Hướng dẫn đăng thực đơn và đặt mã QR tại quầy của quán tham gia.', 'Quán có đơn đầu tiên / quán đã hướng dẫn.'],
  ['Ngày 15–21', 'Thu hút khách quanh quán', 'Marketing', 'Thử hai nội dung trong nhóm cộng đồng địa phương. Gắn mã nguồn riêng cho từng nội dung.', 'Khách có đơn đầu theo nguồn và chi phí trên mỗi khách.'],
  ['Ngày 22–30', 'Đo tỷ lệ khách quay lại', 'Marketing + Vận hành', 'Tổng hợp phản hồi của quán và so sánh hai nhóm khách sau tuần đầu.', 'Khách đặt lại trong 7 ngày / khách đủ 7 ngày theo dõi.'],
] as const;

export function marketingPlan() {
  const phases = h('ol', { class: 'project-phases' });
  for (const [window, title, owner, action, metric] of campaigns) {
    phases.append(h('li', {}, h('span', { class: 'project-day' }, window), h('h4', {}, title),
      h('small', {}, owner), h('p', {}, action), h('p', { class: 'project-measure' }, h('b', {}, 'Đo lường · '), metric)));
  }
  return section('Kế hoạch marketing 30 ngày',
    h('p', { class: 'project-note' }, 'Đề xuất cho một khu vực thí điểm. Ngày 1 tính từ khi Owner duyệt khu vực, người phụ trách và ngân sách.'),
    phases, h('p', { class: 'project-foot' }, 'Phụ trách marketing ghi chi phí và nguồn khách theo chiến dịch. Đối chiếu đơn theo quán mỗi tuần trước khi đề xuất tăng ngân sách.'));
}

export function operatingModel() {
  const list = h('dl', { class: 'project-rhythm' });
  for (const [cadence, title, outcome] of [
    ['Hằng ngày', 'Điều phối vận hành', 'Đối chiếu giao dịch, quán và shipper. Ghi sự cố vào issue, giao một người xử lý và hẹn lần cập nhật tiếp theo.'],
    ['Hằng tuần', 'Rà soát công việc', 'Lead cùng kỹ thuật và marketing rà việc tồn, người phụ trách, mốc bàn giao và kết quả thí điểm.'],
    ['Hằng tháng', 'Quyết định của Owner', 'Đối chiếu chi phí với khách đặt lại. Chốt chiến dịch tiếp tục, điều chỉnh hoặc dừng và ngân sách kỳ sau.'],
  ]) list.append(h('dt', {}, h('span', {}, cadence), title), h('dd', {}, outcome));
  return section('Nhịp điều hành đề xuất', list, h('p', { class: 'project-foot' }, 'Lead điều phối phạm vi và tổng hợp rủi ro. Người triển khai cập nhật bằng chứng trên PR. Owner duyệt nghiệm thu và phát hành.'));
}
