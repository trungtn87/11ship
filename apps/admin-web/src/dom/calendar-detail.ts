import { Calendar, CalendarRule, dateText, Definition, STATES, Work } from '../core/calendar.js';
import { formatDateTime, h, primary } from './dom.js';

export type Save = (data: Record<string, unknown>) => void;

export function input(label: string, control: HTMLInputElement | HTMLSelectElement) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), h('span', { class: 'input-wrap' }, control));
}

export function select(options: Record<string, string>, value = '') {
  return h('select', {}, ...Object.entries(options).map(([key, label]) => h('option', { value: key, selected: key === value }, label)));
}

const CYCLES: Record<string, string> = {
  ONCE: 'Một lần', YEAR: 'Hằng năm', HALF: 'Nửa năm', MONTH: 'Hằng tháng', QUARTER: 'Hằng quý',
  EXPIRY: 'Theo ngày hết hạn', EVENT: 'Theo sự kiện', REQUEST: 'Theo yêu cầu',
};

export function citations(rule: Definition) {
  const block = h('div', { class: 'cal-sources' }, h('strong', {}, rule.type === 'INTERNAL' ? 'Căn cứ nội bộ' : 'Căn cứ và hướng dẫn'));
  if (!rule.sources.length) block.append('Theo hồ sơ doanh nghiệp. Không gắn thông tư cho việc nội bộ.');
  for (const source of rule.sources) {
    if (/^https:\/\//.test(source.url)) block.append(h('a', { href: source.url, target: '_blank', rel: 'noopener noreferrer' },
      source.name + ' · ' + source.article + ' ↗'));
  }
  if (rule.sources.length && !rule.sources.some((s) => s.name.startsWith('TT '))) {
    block.append(h('span', { class: 'hint' }, 'Chưa xác định thông tư riêng cho mục này.'));
  }
  return block;
}

function info(rule: Definition) {
  return h('div', { class: 'cal-info' }, h('p', {}, rule.guidance), citations(rule),
    h('p', { class: 'hint' }, [rule.form, rule.recipient, rule.channel].join(' · ')),
    h('p', { class: 'hint' }, 'Quy tắc ' + rule.code + ' · v' + rule.version + ' · ' + CYCLES[rule.cycle] +
      ' · Mốc áp dụng của quy tắc ' + dateText(rule.effective) + (rule.expires ? ' đến ' + dateText(rule.expires) : '') + ' · ' + rule.transition));
}

export function rulePanel(rule: CalendarRule, data: Calendar, save: Save, simulation: boolean) {
  const applicable = rule.applies === 'APPLICABLE';
  const label = !rule.verified ? 'Bản nháp' : rule.type === 'INTERNAL' ? 'Nội bộ' : 'Pháp luật';
  const panel = h('details', { class: 'cal-row' }, h('summary', {}, h('strong', {}, rule.title),
    h('span', { class: 'hint' }, rule.group + ' · ' + CYCLES[rule.cycle]),
    h('span', { class: 'badge' + (rule.verified ? '' : ' badge-wait') }, label)));
  panel.append(info(rule));
  if (rule.applies === 'NEEDS_VERIFICATION') panel.append(h('p', { class: 'company-plan' }, 'Cần xác minh điều kiện áp dụng.'));
  else if (!applicable) panel.append(h('p', { class: 'hint' }, 'Không áp dụng theo hồ sơ hiện tại.'));
  if (simulation) {
    const preview = h('ul', { class: 'cal-preview' });
    for (const row of rule.preview) preview.append(h('li', {}, (row.period === 'once' ? 'Một lần' : row.period) + ' · ' + dateText(row.dates.adjusted)));
    panel.append(rule.preview.length ? preview : h('p', { class: 'hint' }, 'Chưa có mốc dự kiến cho năm này.'));
    return panel;
  }
  if (data.official && data.can_manage && rule.verified && applicable && ['EVENT', 'REQUEST'].includes(rule.cycle)) {
    const date = h('input', { type: 'date', required: true, min: rule.effective });
    const event = h('form', { class: 'form-actions' }, input('Ngày cần xử lý', date), primary('Thêm vào lịch'));
    event.onsubmit = (e) => { e.preventDefault(); save({ kind: 'event', code: rule.code, version: rule.version, date: date.value }); };
    panel.append(event);
  }
  const days = rule.reminders.filter((n) => n >= 0).join(', ');
  if (!data.can_configure) {
    panel.append(h('p', { class: 'hint' }, 'Phụ trách ' + rule.assignee + ' · Mốc nhắc ' + days + (rule.reminders.includes(-1) ? ' và quá hạn' : '')));
    return panel;
  }
  const assignee = h('input', { value: rule.assignee, required: true, maxlength: '100' });
  const lead = h('input', { type: 'number', value: String(rule.lead), min: '0', max: '365', required: true });
  const reminders = h('input', { value: days, maxlength: '150' });
  const late = h('input', { type: 'checkbox', checked: rule.reminders.includes(-1) });
  const form = h('form', { class: 'cal-info' }, h('div', { class: 'company-grid' },
    input('Người phụ trách mặc định', assignee), input('Hạn nội bộ sớm hơn (ngày)', lead),
    input('Nhắc trước (ngày), 0 là đúng hạn', reminders), h('label', {}, late, ' Nhắc quá hạn')),
    h('p', { class: 'hint' }, 'Mốc nhắc áp dụng cho việc đang mở. Hạn và người phụ trách chỉ thay đổi với việc mới.'),
    h('div', { class: 'form-actions' }, primary('Lưu phiên bản mới')));
  reminders.oninput = () => reminders.setCustomValidity('');
  form.onsubmit = (e) => {
    e.preventDefault();
    const stages = reminders.value.trim() ? reminders.value.split(',').map((s) => /^\d+$/.test(s.trim()) ? Number(s) : NaN) : [];
    if (late.checked) stages.push(-1);
    if (stages.some((n) => !Number.isInteger(n) || n > 365) || new Set(stages).size !== stages.length || stages.length > 32) {
      reminders.setCustomValidity('Dùng tối đa 32 mốc khác nhau từ 0 đến 365, phân cách bằng dấu phẩy.');
      reminders.reportValidity();
      return;
    }
    save({ kind: 'configure', code: rule.code, version: rule.version, lead: Number(lead.value), assignee: assignee.value, reminders: stages });
  };
  panel.append(form);
  return panel;
}

const PAYMENT: Record<string, string> = { DUE: 'Chưa trả', PARTIAL: 'Một phần', PAID: 'Đã trả đủ' };

export function taskPanel(task: Work, data: Calendar, save: Save) {
  const rule = task.rule;
  const dates = task.dates;
  const panel = h('details', { class: 'cal-row', id: 'work-' + task.key }, h('summary', {},
    h('strong', {}, rule.title), h('span', { class: 'hint' }, task.assignee + ' · ' + dateText(dates.internal)),
    h('span', { class: 'badge' }, STATES[task.state])), info(rule),
    h('p', {}, 'Kỳ ' + (task.period === 'once' ? 'một lần' : task.period) + ' · Hạn gốc ' + dateText(dates.original) +
      ' · Sau điều chỉnh ' + dateText(dates.adjusted) + ' · Nội bộ ' + dateText(dates.internal) +
      (dates.document ? ' · ' + dates.document : '') + (task.completed ? ' · Hoàn thành ' + dateText(task.completed) : '')),
    h('p', { class: 'hint' }, 'Người duyệt ' + (task.reviewer || 'chưa xác nhận')));
  const disabled = !task.next.length;
  const checks = rule.checklist.map((_, i) => h('input', { type: 'checkbox', checked: task.checked.includes(i), disabled }));
  const fields = h('div', { class: 'company-grid' });
  const field = (name: string, value: string, lock = false) => {
    const control = h('input', { value, maxlength: '300', disabled: disabled || lock });
    fields.append(input(name, control));
    return control;
  };
  const assignee = field('Phụ trách', task.assignee);
  assignee.required = true;
  assignee.maxLength = 100;
  const priority = select({ NORMAL: 'Bình thường', HIGH: 'Cao', LOW: 'Thấp' }, task.priority);
  priority.disabled = disabled;
  fields.append(input('Ưu tiên', priority));
  const link = (label: string, ref: string, evidence = false) => {
    const files = (task.files ?? []).filter((file) => !evidence || file.category === 'RECEIPT');
    const options = Object.fromEntries(files.map((file) => [file.ref, file.title]));
    if (ref && !options[ref]) options[ref] = 'Tham chiếu cũ · Cần đối chiếu';
    const control = select({ '': 'Chưa liên kết', ...options }, ref);
    control.disabled = disabled;
    fields.append(input(label, control));
    return control;
  };
  const attachment = link('Tài liệu đã duyệt', task.attachment);
  const proof = link(rule.proof ? 'Bằng chứng bắt buộc khi đóng' : 'Biên nhận', task.proof, true);
  if (rule.payment) field('Thanh toán theo chứng từ đã duyệt', PAYMENT[task.payment] ?? task.payment, true);
  if (rule.proof || rule.payment) panel.append(h('p', { class: 'hint' },
    'Trong Kho tài liệu, chọn công việc này khi nộp biên nhận hoặc chứng từ. Chỉ dùng phiên bản mới nhất đã duyệt.'));
  const note = field('Ghi chú hoặc lý do', task.note);
  const form = h('form', { class: 'cal-info' }, h('div', { class: 'company-list' },
    ...checks.map((box, i) => h('label', {}, box, rule.checklist[i]))), fields);
  if (!disabled) {
    const next = select({ '': 'Chọn trạng thái', ...Object.fromEntries(task.next.map((s) => [s, STATES[s]])) });
    next.required = true;
    const reason = ['EXEMPT', 'INAPPLICABLE', 'REOPENED', 'REJECTED', 'SUPPLEMENT'];
    next.onchange = () => {
      note.required = reason.includes(next.value);
      proof.required = next.value === 'DONE' && rule.proof;
      for (const check of checks) check.required = next.value === 'DONE';
    };
    form.append(h('div', { class: 'form-actions' }, input('Chuyển sang', next), primary('Cập nhật công việc')));
    form.onsubmit = (e) => {
      e.preventDefault();
      save({ kind: 'transition', code: rule.code, key: task.key, version: task.revision, state: next.value,
        checked: checks.flatMap((box, i) => box.checked ? [i] : []), priority: priority.value, assignee: assignee.value,
        proof: proof.value, attachment: attachment.value, payment: task.payment,
        note: note.value, receipt: task.receipt });
    };
  }
  panel.append(form, h('details', {}, h('summary', {}, 'Lịch sử xử lý (' + task.revision + ')'),
    ...task.history.map((item) => h('p', { class: 'hint' }, formatDateTime(item.at) + ' · ' + STATES[item.state] +
      ' · ' + (item.actor ?? 'Hệ thống') + (item.note ? ' · ' + item.note : '')))));
  return panel;
}
