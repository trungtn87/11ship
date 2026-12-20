import { ComplianceReportView } from './compliance-report-view.js';
import { DocumentsView } from './documents-view.js';
import { CalendarView } from './calendar-view.js';
import { Company, ComplianceSource, STATUS, Update } from '../core/compliance-api.js';
import { commandFailureText } from '../core/commands.js';
import { formatDateTime, h, primary, secondary } from './dom.js';
import { emptyPanel, failurePanel, skeleton } from './states.js';

export interface Host {
  documents: boolean;
  assignedOnly: boolean;
  newKey(): string;
  changed?(): void;
  lost(): void;
  forbidden(): void;
  home(): void;
  login(): void;
}

const CHOICE: Record<string, string> = { '': 'Chưa rõ', YES: 'Có', NO: 'Không' };
const PAGES = { tasks: 'Việc thành lập', profile: 'Hồ sơ doanh nghiệp', history: 'Lịch sử', calendar: 'Lịch nghĩa vụ', catalog: 'Quy tắc', documents: 'Kho tài liệu', reports: 'Báo cáo & đối chiếu' };
type Section = keyof typeof PAGES;

function action(text: string, run: () => void) {
  const button = secondary(text);
  button.addEventListener('click', run);
  return button;
}

function labeled(label: string, control: HTMLInputElement | HTMLSelectElement) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), h('span', { class: 'input-wrap' }, control));
}

export class ComplianceView {
  private page: Section = 'tasks';
  private disposed = false;
  private latest = 0;
  private pending = false;
  private current = 0;
  private readonly panel = h('section', { class: 'content content-wide company', 'aria-labelledby': 'company-title' });
  private readonly notice = h('div', { role: 'status', class: 'hint' });
  private readonly body = h('div', { class: 'company-body' });

  constructor(root: HTMLElement, private readonly source: ComplianceSource, private readonly host: Host) {
    if (location.hash === '#calendar') this.page = 'calendar';
    root.replaceChildren(this.panel);
  }

  dispose(): void {
    this.disposed = true;
    this.panel.remove();
  }

  async load(version?: number, message = '', focus?: string): Promise<void> {
    const ticket = ++this.latest;
    this.panel.replaceChildren(skeleton());
    if (this.host.assignedOnly) {
      this.panel.replaceChildren(h('h1', { id: 'company-title', class: 'title' }, 'Tài liệu được giao'), this.body);
      return new DocumentsView(this.body, this.source, this.host).load();
    }
    const result = await this.source.read(version);
    if (this.disposed || ticket !== this.latest) return;
    if (result.kind === 'failed') {
      if (result.failure === 'session-expired') this.host.lost();
      if (result.failure === 'forbidden') this.host.forbidden();
      this.panel.replaceChildren(failurePanel(result.failure, {
        retry: () => void this.load(version), login: this.host.login, home: this.host.home,
      }, result.retryAfterSec));
      return;
    }
    if (version === undefined) this.current = result.data.version;
    this.render(result.data);
    this.notice.textContent = message;
    if (focus) this.body.querySelector<HTMLInputElement>('#company-' + focus)?.focus({ preventScroll: true });
  }

  private render(data: Company): void {
    if (this.page === 'reports' && !data.can_report) this.page = 'tasks';
    const tabs = h('nav', { class: 'tabs', 'aria-label': 'Hành chính' });
    for (const page of Object.keys(PAGES) as Section[]) {
      if (page === 'reports' && !data.can_report) continue;
      if (page === 'documents' && !this.host.documents) continue;
      const active = page === this.page;
      const tab = h('button', { type: 'button', class: active ? 'tab tab-active' : 'tab',
        'aria-current': active ? 'page' : undefined }, PAGES[page]);
      tab.addEventListener('click', () => {
        if (this.pending || active) return;
        this.page = page;
        void this.load();
      });
      tabs.append(tab);
    }
    const header = h('header', { class: 'content-head' },
      h('h1', { class: 'title', id: 'company-title' }, 'Hành chính'),
      h('span', { class: data.planning ? 'badge badge-wait' : 'badge' }, STATUS[data.status]));
    const caption = h('p', { class: 'hint' }, data.profile.name || 'Hồ sơ chung của 11Food và 11Ship',
      data.effective_at ? ' · Phiên bản ' + String(data.version) + ' · Hiệu lực từ ' + formatDateTime(data.effective_at) : '');
    this.notice.replaceChildren();
    this.panel.replaceChildren(header, caption, tabs, this.notice, this.body);
    this.body.inert = false;
    this.body.replaceChildren();
    if (this.page === 'reports') {
      void new ComplianceReportView(this.body, this.source, this.host, data.today).load();
    } else if (this.page === 'documents') {
      void new DocumentsView(this.body, this.source, this.host).load();
    } else if (this.page === 'calendar' || this.page === 'catalog') {
      void new CalendarView(this.body, this.source, this.host, this.page === 'catalog').load();
    } else if (this.page === 'tasks') {
      if (data.planning) {
        this.body.append(h('p', { class: 'company-plan' }, 'Chỉ lập kế hoạch trước khi thành lập. Chưa phát sinh lịch thuế hay cảnh báo quá hạn.'));
      }
      this.tasks(data, data.can_manage);
    } else if (this.page === 'history') {
      this.history(data);
    } else {
      this.profile(data);
    }
  }

  private history(data: Company): void {
    if (!data.version) {
      this.body.append(emptyPanel('Chưa có lịch sử', 'Mỗi lần lưu hồ sơ hoặc cập nhật việc thành lập sẽ tạo một phiên bản.'));
      return;
    }
    const older = action('Bản trước', () => void this.load(data.version - 1));
    const newer = action('Bản sau', () => void this.load(data.version + 1));
    older.disabled = data.version <= 1;
    newer.disabled = data.version >= this.current;
    this.body.append(h('div', { class: 'content-head' },
      h('h2', { class: 'subtitle' }, 'Phiên bản ' + String(data.version) + ' / ' + String(this.current)),
      h('div', { class: 'form-actions' }, older, newer)));
    this.summary(data);
    this.tasks(data, false);
  }

  private tasks(data: Company, editable: boolean): void {
    for (const after of data.planning ? [false] : [true, false]) {
      const items = data.checklist.filter((item) => item.after === after);
      const done = items.filter((item) => item.done).length;
      const list = h('div', { class: 'company-list' });
      const title = after ? 'Sau khi được cấp đăng ký' : 'Chuẩn bị thành lập';
      const group = h('section', { class: 'company-group' },
        h('div', { class: 'content-head' }, h('h2', { class: 'subtitle' }, title),
          h('span', { class: 'hint' }, String(done) + ' / ' + String(items.length) + ' đã làm')),
        h('progress', { max: String(items.length), value: String(done), 'aria-label': title }), list);
      for (const item of items) {
        const box = h('input', { id: 'company-' + item.key, type: 'checkbox', checked: item.done, disabled: !editable });
        box.addEventListener('change', () => {
          const checked = box.checked;
          box.checked = item.done;
          void this.save({ expected_version: data.version, item: item.key, done: checked });
        });
        list.append(h('label', {}, box, h('span', {}, item.label)));
      }
      this.body.append(group);
    }
  }

  private summary(data: Company): void {
    for (const group of new Set(data.fields.map((f) => f.group))) {
      const rows = h('dl', { class: 'company-grid' });
      for (const field of data.fields.filter((f) => f.group === group)) {
        const value = data.profile[field.key];
        const text = field.kind === 'choice' ? CHOICE[value] : !value ? 'Chưa xác định' : field.kind === 'money' ? BigInt(value).toLocaleString('vi-VN')
          : field.kind === 'date' ? value.split('-').reverse().join('/') : value;
        rows.append(h('div', {}, h('dt', { class: 'hint' }, field.label), h('dd', {}, text)));
      }
      this.body.append(h('section', { class: 'company-group' }, h('h2', { class: 'subtitle' }, group), rows));
      if (group === 'Nhân sự và bảo hiểm' && !data.profile.employs_workers && !data.profile.employees) {
        this.body.append(h('p', { class: 'company-plan' }, 'Cần xác minh tình hình sử dụng lao động. Rà soát BHXH của người quản lý kể cả khi không hưởng lương.'));
      }
    }
  }

  private profile(data: Company): void {
    if (data.can_manage) {
      const edit = primary(data.version ? 'Cập nhật hồ sơ' : 'Lập hồ sơ', 'button');
      edit.id = 'company-edit';
      edit.addEventListener('click', () => this.edit(data));
      this.body.append(h('div', { class: 'content-head' },
        h('h2', { class: 'subtitle' }, 'Hồ sơ doanh nghiệp'), h('div', { class: 'form-actions' }, edit)));
    }
    if (!Object.values(data.profile).some(Boolean)) {
      this.body.append(emptyPanel('Chưa có thông tin doanh nghiệp', 'Thông tin chưa xác định có thể để trống khi lập kế hoạch.'));
    } else this.summary(data);
  }

  private edit(data: Company): void {
    this.notice.textContent = 'Để trống thông tin chưa xác định. Không nhập mật khẩu, khóa ký số hoặc thông tin đăng nhập ngân hàng.';
    const form = h('form', { class: 'company-body', autocomplete: 'off' });
    const status = h('select', { name: 'status', id: 'company-status' });
    for (const [value, label] of Object.entries(STATUS)) status.append(h('option', { value, selected: value === data.status }, label));
    form.append(labeled('Tình trạng doanh nghiệp', status));
    const controls = new Map<string, HTMLInputElement | HTMLSelectElement>();
    for (const group of new Set(data.fields.map((f) => f.group))) {
      const grid = h('div', { class: 'company-grid' });
      for (const field of data.fields.filter((f) => f.group === group)) {
        if (field.kind === 'choice') {
          const select = h('select', { name: field.key });
          for (const [value, label] of Object.entries(CHOICE)) {
            select.append(h('option', { value, selected: data.profile[field.key] === value }, label));
          }
          controls.set(field.key, select);
          grid.append(labeled(field.label, select));
          continue;
        }
        const pattern = field.kind === 'money' ? '0|[1-9][0-9]{0,29}' : field.kind === 'count' ? '0|[1-9][0-9]{0,8}'
          : field.kind === 'tax_id' ? '[0-9]{10}' : undefined;
        const input = h('input', { name: field.key, value: data.profile[field.key], maxlength: '500', pattern,
          type: field.kind === 'date' ? 'date' : 'text', inputmode: pattern ? 'numeric' : undefined,
          title: pattern ? (field.kind === 'tax_id' ? 'Nhập 10 chữ số' : 'Nhập số nguyên không âm, không có dấu phân cách') : undefined });
        controls.set(field.key, input);
        grid.append(labeled(field.label, input));
      }
      form.append(h('section', { class: 'company-group' }, h('h2', { class: 'subtitle' }, group), grid));
    }
    const date = controls.get('registered_on');
    const start = controls.get('first_period_start');
    const end = controls.get('first_period_end');
    if (start && end instanceof HTMLInputElement) {
      start.addEventListener('change', () => { end.min = start.value; });
      end.min = start.value;
    }
    if (date instanceof HTMLInputElement) {
      date.max = data.today;
      const submitted = controls.get('submitted_on');
      if (submitted instanceof HTMLInputElement) {
        submitted.max = data.today;
        submitted.addEventListener('change', () => { date.min = submitted.value; });
        date.min = submitted.value;
      }
      const sync = () => {
        date.disabled = ['PLANNED', 'REGISTRATION_SUBMITTED'].includes(status.value);
        date.required = !date.disabled;
      };
      status.addEventListener('change', sync);
      sync();
    }
    const cancel = action('Hủy', () => this.render(data));
    form.append(h('div', { class: 'form-actions sticky-save-bar' }, cancel, primary('Lưu hồ sơ')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const profile = Object.fromEntries([...controls].map(([key, input]) => [key, input.disabled ? '' : input.value]));
      void this.save({ expected_version: data.version, status: status.value, profile });
    });
    this.body.replaceChildren(form);
    status.focus();
  }

  private async save(update: Update, key = this.host.newKey()): Promise<void> {
    if (this.pending || this.disposed) return;
    this.pending = true;
    this.body.inert = true;
    this.notice.textContent = 'Đang lưu…';
    const result = await this.source.save(update, key);
    if (this.disposed) return;
    this.pending = false;
    if (result.kind === 'ok') {
      this.host.changed?.();
      this.body.inert = false;
      await this.load(undefined, 'Đã lưu thay đổi.', 'item' in update ? update.item : undefined);
      return;
    }
    if (result.kind === 'session-expired') return this.host.lost();
    if (result.kind === 'forbidden') {
      this.body.replaceChildren();
      this.host.forbidden();
    }
    this.body.inert = result.kind === 'unknown' || result.kind === 'conflict';
    const reload = action('Tải lại', () => { this.body.inert = false; void this.load(); });
    this.notice.replaceChildren(h('p', { class: 'message message-error', role: 'alert' }, commandFailureText(result)),
      h('div', { class: 'form-actions' }, result.kind === 'unknown' ? action('Thử lại', () => void this.save(update, key)) : undefined, reload));
    this.notice.scrollIntoView({ block: 'nearest' });
  }
}
