import { ComplianceSource } from '../core/compliance-api.js';
import { CompanyFile, DECISIONS, Library, TYPES } from '../core/documents.js';
import { commandFailureText } from '../core/commands.js';
import { dateText, remaining } from '../core/calendar.js';
import { input, select } from './calendar-detail.js';
import type { Host } from './compliance-view.js';
import { decisionForm, uploadForm } from './document-form.js';
import { formatDateTime, h, primary, secondary } from './dom.js';
import { emptyPanel, failurePanel, skeleton } from './states.js';

function action(label: string, run: () => void) {
  const button = secondary(label);
  button.onclick = run;
  return button;
}

const EVENTS: Record<string, string> = {
  upload: 'Nộp', approved: 'Duyệt', rejected: 'Từ chối', supplement: 'Yêu cầu bổ sung',
  preview: 'Xem trước', download: 'Tải về', history: 'Xem nhật ký',
};

function retention(category: string) {
  if (['PAYMENT', 'TAX', 'PAYROLL'].includes(category)) return 'Giữ mọi phiên bản để đối chiếu kế toán. Rà thời hạn lưu theo kỳ và quy định áp dụng.';
  if (category === 'HR') return 'Giữ lịch sử nhân sự trong phạm vi được cấp quyền. Rà lại quyền truy cập khi thay đổi nhân sự.';
  if (['INCOMING', 'OUTGOING', 'RECEIPT'].includes(category)) return 'Giữ bản gốc và lịch sử xử lý cùng công việc, kể cả khi đã đóng.';
  return 'Giữ các phiên bản để đối chiếu. Hết hạn hiệu lực không tự xóa tài liệu.';
}

function amount(value: string) {
  return BigInt(value).toLocaleString('vi-VN') + ' đ';
}

async function showFile(output: HTMLElement, file: CompanyFile, data: string, download: boolean) {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  if (!output.isConnected) return;
  if (Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('') !== file.sha256) {
    output.textContent = 'SHA-256 không khớp. Đã chặn tệp.';
    return;
  }
  if (download) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    h('a', { href: url, download: file.metadata.filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    output.textContent = 'Đã kiểm tra SHA-256 và gửi tệp đến trình duyệt.';
  } else if (file.metadata.mime === 'application/xml') {
    output.replaceChildren(h('pre', { class: 'doc-preview' }, new TextDecoder().decode(bytes)));
  } else {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: file.metadata.mime }));
    const canvas = h('canvas', { class: 'doc-preview', 'aria-label': file.metadata.title });
    const ratio = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    output.replaceChildren(canvas);
  }
}

export class DocumentsView {
  private readonly status = h('div', { role: 'status', class: 'hint' });
  private readonly panel = h('div', { class: 'company-body' });
  private saving = false;

  constructor(private readonly root: HTMLElement, private readonly source: ComplianceSource, private readonly host: Host) {
    root.replaceChildren(this.status, this.panel);
  }

  async load(message = '') {
    this.panel.replaceChildren(skeleton());
    const result = await this.source.library();
    if (!this.panel.isConnected) return;
    this.panel.inert = false;
    if (result.kind === 'failed') {
      if (result.failure === 'session-expired') return this.host.lost();
      if (result.failure === 'forbidden') this.host.forbidden();
      this.panel.replaceChildren(failurePanel(result.failure, { ...this.host, retry: () => void this.load() }, result.retryAfterSec));
      return;
    }
    this.status.textContent = message;
    this.render(result.data);
  }

  private save = async (body: Record<string, unknown>, key = this.host.newKey()) => {
    if (this.saving) return;
    this.saving = this.panel.inert = true;
    const result = await this.source.submit(body, key);
    this.saving = false;
    if (!this.panel.isConnected) return;
    if (result.kind === 'ok') return this.load(body.kind === 'upload' ? 'Đã nộp tài liệu để duyệt.' : 'Đã ghi nhận quyết định.');
    if (result.kind === 'session-expired') return this.host.lost();
    if (result.kind === 'forbidden') return this.load();
    this.panel.inert = result.kind === 'unknown';
    this.status.replaceChildren(commandFailureText(result, {
      ADMIN_INPUT_INVALID: 'Kiểm tra thông tin, nhóm quyền, định dạng và nội dung tệp. Tệp mã hóa hoặc có mã thực thi sẽ bị từ chối.',
    }) ?? '', action('Tải lại', () => void this.load()));
    if (result.kind === 'unknown') this.status.append(action('Thử lại', () => void this.save(body, key)));
    this.status.scrollIntoView({ block: 'center' });
  };

  private render(data: Library) {
    const latest = data.files.filter((f) => f.version === f.latest);
    const add = primary('Thêm tài liệu', 'button');
    const editor = h('div', {});
    const edit = (file?: CompanyFile) => {
      editor.replaceChildren(uploadForm(data, this.save, () => editor.replaceChildren(), file));
      editor.scrollIntoView({ block: 'start' });
    };
    add.onclick = () => edit();
    const search = h('input', { type: 'search', placeholder: 'Tên, thẻ, số, cơ quan…' });
    const category = select({ '': 'Tất cả loại', ...Object.fromEntries(data.categories.map((c) => [c, TYPES[c]])) });
    const state = select({ '': 'Tất cả trạng thái', ...DECISIONS, EXPIRING: 'Hết hạn trong 30 ngày', EXPIRED: 'Đã hết hạn', DUE: 'Còn phải trả' });
    const matchesState = (file: CompanyFile) => {
      const days = remaining(file.metadata.expires, data.today);
      if (state.value === 'EXPIRING') return days >= 0 && days <= 30;
      if (state.value === 'EXPIRED') return days < 0;
      if (state.value === 'DUE') return file.state === 'APPROVED' && ['DUE', 'PARTIAL'].includes(file.settlement);
      return !state.value || state.value === file.state;
    };
    const list = h('div', { class: 'cal-list doc-list' });
    const filter = () => {
      const matches = latest.filter((file) => (!category.value || category.value === file.category) && matchesState(file) &&
        Object.values(file.metadata).join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
      list.replaceChildren();
      if (!matches.length) list.append(emptyPanel(latest.length ? 'Không có kết quả' : 'Chưa có tài liệu',
        latest.length ? 'Thử từ khóa hoặc loại khác.' : data.write ? 'Nộp tài liệu đầu tiên để bắt đầu.' : 'Tài liệu thuộc phạm vi của bạn sẽ hiện ở đây.'));
      for (const file of matches) {
        const row = h('details', { class: 'cal-row' }, h('summary', {},
          h('strong', {}, file.metadata.title + ' · v' + file.version),
          h('span', { class: 'hint' }, [TYPES[file.category], file.metadata.reference, file.metadata.issued && dateText(file.metadata.issued)].filter(Boolean).join(' · ')),
          h('span', { class: file.state === 'APPROVED' ? 'badge' : 'badge badge-wait' }, DECISIONS[file.state])));
        row.ontoggle = () => {
          if (!row.open || row.children.length > 1) return;
          row.append(this.detail(data, file, () => edit(file)));
          if (file.version > 1 && data.full) {
            const older = data.files.filter((f) => f.id === file.id && f.version !== file.version);
            for (const old of older) row.append(h('details', {}, h('summary', {}, 'Bản ' + old.version + ' · ' + DECISIONS[old.state]), this.detail(data, old)));
          }
        };
        list.append(row);
      }
    };
    search.oninput = category.onchange = state.onchange = filter;
    const count = latest.filter((f) => f.state === 'PENDING').length;
    this.panel.replaceChildren(h('div', { class: 'content-head doc-head' }, h('h2', { class: 'subtitle' },
      latest.length + ' hồ sơ' + (data.full ? ' · ' + count + ' chờ duyệt' : ' được giao')), data.write ? add : undefined),
      editor, h('div', { class: 'doc-filters' }, input('Tìm tài liệu', search), input('Loại hồ sơ', category), input('Trạng thái', state)), list);
    filter();
  }

  private detail(data: Library, file: CompanyFile, edit?: () => void) {
    const m = file.metadata;
    const output = h('div', { role: 'status', class: 'cal-info' });
    const actions = h('div', { class: 'form-actions' }, action('Tải về', () => void this.open(file, output, 'download')));
    if (['application/xml', 'image/png', 'image/jpeg'].includes(m.mime)) actions.append(action('Xem trước', () => void this.open(file, output, 'preview')));
    if (data.full) actions.append(action('Nhật ký', () => void this.open(file, output, 'history')));
    const active = !file.task || data.tasks.some((task) => task.key === file.task);
    if (edit && data.write && active) actions.append(action('Nộp bản mới', edit));
    const block = h('section', { class: 'cal-info' },
      h('p', {}, [m.filename, m.reference, m.issued && dateText(m.issued), Math.ceil(file.size / 1024) + ' KiB', m.issuer, m.tags].filter(Boolean).join(' · ')),
      h('details', {}, h('summary', {}, 'Kiểm tra toàn vẹn và lưu trữ'),
        h('p', { class: 'hint' }, 'SHA-256 · ' + file.sha256),
        h('p', { class: 'hint' }, retention(file.category))),
      h('p', { class: 'hint' }, 'Nộp ngày ' + formatDateTime(file.created) + (file.uploader ? ' · ' + file.uploader : '')));
    if (m.expires) block.append(h('p', {}, (m.expires < data.today ? 'Đã hết hạn ' : 'Hết hạn ') + dateText(m.expires)));
    if (file.task) block.append(h('p', {}, 'Công việc · ' + (data.tasks.find((t) => t.key === file.task)?.title ?? file.task)));
    if (file.assigned) block.append(h('p', {}, 'Giao cho · ' + file.assigned));
    if (file.due && file.paid) block.append(h('p', { class: 'company-plan' },
      (file.state === 'APPROVED' ? 'Đã xác nhận' : 'Chưa xác nhận') + ' · Đã trả ' + amount(file.paid) + ' / ' + amount(file.due) +
      ' · Còn ' + amount(String(BigInt(file.due) - BigInt(file.paid)))));
    if (m.note) block.append(h('p', {}, m.note));
    if (file.decided) block.append(h('p', {}, [DECISIONS[file.state], formatDateTime(file.decided), file.reviewer, file.reason].filter(Boolean).join(' · ')));
    block.append(actions, output);
    if (edit && data.approve && file.state === 'PENDING') block.append(decisionForm(file, this.save));
    return block;
  }

  private async open(file: CompanyFile, output: HTMLElement, mode: 'download' | 'preview' | 'history') {
    output.replaceChildren(skeleton());
    const result = await this.source.file(file, mode);
    if (!output.isConnected) return;
    if (result.kind === 'failed') {
      if (result.failure === 'session-expired') return this.host.lost();
      if (result.failure === 'forbidden') return this.load();
      output.textContent = 'Không đọc được tệp hoặc kiểm tra toàn vẹn thất bại.';
    } else if (result.data.events) {
      output.replaceChildren(...result.data.events.map((e) => h('p', { class: 'hint' },
        [formatDateTime(e.at), EVENTS[e.action.split('.')[2]], 'v' + e.version, e.actor].join(' · '))));
    } else if (result.data.data) {
      try {
        await showFile(output, file, result.data.data, mode === 'download');
      } catch {
        output.textContent = 'Trình duyệt không mở được tệp này.';
      }
    }
  }
}
