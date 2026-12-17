import { CompanyFile, Library, TYPES } from '../core/documents.js';
import { input, select } from './calendar-detail.js';
import { h, primary, secondary } from './dom.js';

export type Submit = (data: Record<string, unknown>) => void;

export function uploadForm(library: Library, submit: Submit, cancel: () => void, previous?: CompanyFile) {
  const meta = previous?.metadata;
  const fields = h('div', { class: 'company-grid' });
  const field = (label: string, name: string, value = '', required = false, type = 'text') => {
    const control = h('input', { name, type, value, maxlength: '160', required });
    fields.append(input(label, control));
    return control;
  };
  const category = select(Object.fromEntries(library.categories.map((key) => [key, TYPES[key]])), previous?.category ?? 'GENERAL');
  category.name = 'category';
  const tasks = Object.fromEntries(library.tasks.map((t) => [t.key, t.title]));
  const task = select({ '': 'Không liên kết', ...tasks }, previous?.task);
  const scope = select(Object.fromEntries(library.categories.filter((key) => ['GENERAL', 'TAX', 'HR', 'PAYROLL'].includes(key))
    .map((key) => [key, { GENERAL: 'Theo loại và công việc', HR: 'Nhân sự', TAX: 'Tài chính', PAYROLL: 'Nhân sự và tài chính' }[key] ?? key])), meta?.sensitivity);
  scope.disabled = task.disabled = category.disabled = !!previous;
  fields.append(input('Loại hồ sơ', category), input('Công việc', task), input('Giới hạn thêm quyền xem', scope));
  field('Tên hồ sơ *', 'title', meta?.title, true);
  const official = [field('Số công văn hoặc biên nhận', 'reference', meta?.reference), field('Cơ quan gửi hoặc nhận', 'issuer', meta?.issuer),
    field('Ngày ban hành', 'issued', meta?.issued, false, 'date')];
  official[0].maxLength = 100;
  field('Ngày hết hạn', 'expires', meta?.expires, false, 'date');
  field('Thẻ tìm kiếm', 'tags', meta?.tags);
  field('Ghi chú nội bộ', 'note', meta?.note).maxLength = 300;
  field('Giao bản đã duyệt cho Admin (UUID)', 'assigned', previous?.assigned);
  const money = [field('Phải trả (đồng)', 'due', previous?.due), field('Đã trả lũy kế (đồng)', 'paid', previous?.paid)];
  const hint = h('p', { class: 'hint' });
  const update = () => {
    const required = ['RECEIPT', 'INCOMING', 'OUTGOING', 'PAYMENT'].includes(category.value);
    for (const control of official) control.required = required;
    const payment = category.value === 'PAYMENT';
    for (const control of money) {
      control.disabled = !payment;
      control.required = payment;
      control.inputMode = 'numeric';
      control.pattern = '0|[1-9][0-9]{0,17}';
      control.closest('label')?.toggleAttribute('hidden', !payment);
    }
    hint.textContent = (required ? 'Cần số, cơ quan và ngày ban hành. ' : '') + (payment
      ? 'Ghi nhận lũy kế, không chuyển tiền. Mỗi công việc dùng một hồ sơ thanh toán, cập nhật bằng phiên bản mới.'
      : 'Hồ sơ lương cần cả quyền nhân sự và tài chính. Phân loại chính xác trước khi chia sẻ.');
  };
  category.onchange = update;
  update();
  const file = h('input', { type: 'file', required: true, accept: '.pdf,.docx,.xlsx,.xml,.png,.jpg,.jpeg' });
  const close = secondary('Hủy');
  close.onclick = cancel;
  const send = primary('Gửi duyệt');
  const form = h('form', { class: 'company-group doc-upload' },
    h('h2', { class: 'subtitle' }, previous ? 'Nộp phiên bản ' + (previous.version + 1) : 'Thêm tài liệu'),
    h('p', { class: 'company-plan' }, 'Không tải mật khẩu thuế, khóa ký số hay thông tin đăng nhập ngân hàng. Bản mới sẽ thay bản đang chia sẻ và cần duyệt lại.'),
    hint, fields, input('PDF, DOCX, XLSX, XML, PNG hoặc JPEG · Tối đa 5 MiB', file),
    h('div', { class: 'form-actions' }, close, send));
  file.onchange = () => {
    const size = file.files?.[0]?.size ?? 0;
    file.setCustomValidity(size > 0 && size <= 5242880 ? '' : 'Chọn tệp có nội dung, tối đa 5 MiB.');
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const selected = file.files?.[0];
    if (!selected || send.disabled) return;
    const values = Object.fromEntries(new FormData(form));
    const change = {
      ...values, kind: 'upload', category: category.value, sensitivity: scope.value,
      task: task.value, revision: library.tasks.find((t) => t.key === task.value)?.revision,
      id: previous?.id, version: previous?.version ?? 0, filename: selected.name, mime: selected.type,
    };
    const reader = new FileReader();
    send.disabled = true;
    reader.onloadend = () => {
      send.disabled = false;
      if (!form.isConnected) return;
      if (typeof reader.result !== 'string') {
        hint.textContent = 'Không đọc được tệp. Hãy chọn lại.';
        return;
      }
      submit({ ...change, data: reader.result.split(',')[1] });
    };
    reader.readAsDataURL(selected);
  };
  return form;
}

export function decisionForm(file: CompanyFile, submit: Submit) {
  const choice = select({ '': 'Chọn quyết định', APPROVED: 'Duyệt', SUPPLEMENT: 'Yêu cầu bổ sung', REJECTED: 'Từ chối' });
  choice.required = true;
  const reason = h('input', { maxlength: '300' });
  choice.onchange = () => { reason.required = choice.value !== 'APPROVED'; };
  const form = h('form', { class: 'cal-info doc-decision' },
    h('div', { class: 'company-grid' }, input('Quyết định', choice), input('Lý do nếu chưa duyệt', reason)),
    h('div', { class: 'form-actions' }, primary('Xác nhận quyết định')));
  form.onsubmit = (event) => {
    event.preventDefault();
    submit({ kind: 'decision', id: file.id, version: file.version, decision: choice.value, reason: reason.value });
  };
  return form;
}
