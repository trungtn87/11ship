import { Calendar, dateText, openWork, remaining, STATES, Work } from '../core/calendar.js';
import { ComplianceSource } from '../core/compliance-api.js';
import { commandFailureText } from '../core/commands.js';
import { citations, input, rulePanel, select, taskPanel } from './calendar-detail.js';
import { h, primary, secondary } from './dom.js';
import { emptyPanel, failurePanel, skeleton } from './states.js';

interface Host {
  newKey(): string;
  lost(): void;
  forbidden(): void;
  home(): void;
  login(): void;
  changed?(): void;
}

function choices(items: string[], title: string) {
  return { '': title, ...Object.fromEntries([...new Set(items)].map((key) => [key, key])) };
}

function numbers(data: Calendar) {
  const tasks = data.tasks;
  const open = tasks.filter(openWork);
  const days = (t: Work) => remaining(t.dates.internal, data.today);
  const upcoming = (limit: number) => open.filter((t) => days(t) > 0 && days(t) <= limit).length;
  const year = tasks.filter((t) => t.dates.internal.startsWith(data.today.slice(0, 4)) && !['INAPPLICABLE', 'EXEMPT'].includes(t.state));
  return [
    ['Hôm nay', open.filter((t) => days(t) === 0).length], ['Quá hạn', open.filter((t) => days(t) < 0).length],
    ['Trong 7 ngày', upcoming(7)], ['Trong 30 ngày', upcoming(30)],
    ['Chờ duyệt', open.filter((t) => t.state === 'PENDING').length], ['Cần bổ sung', open.filter((t) => t.state === 'SUPPLEMENT').length],
    ['Cần xác minh', open.filter((t) => t.state === 'VERIFY').length],
    ['Giấy tờ sắp hết hạn', open.filter((t) => t.rule.cycle === 'EXPIRY' && remaining(t.dates.adjusted, data.today) >= 0 && remaining(t.dates.adjusted, data.today) <= 30).length],
    ['Đã xác nhận trả đủ', tasks.filter((t) => t.payment === 'PAID').length],
    ['Hoàn thành năm nay', year.filter((t) => t.state === 'DONE').length + '/' + year.length],
  ];
}

export class CalendarView {
  private readonly status = h('div', { role: 'status', class: 'hint' });
  private readonly body = h('div', { class: 'company-body' });
  private simulation = '';
  private saving = false;
  private ticket = 0;

  constructor(private readonly root: HTMLElement, private readonly source: ComplianceSource,
    private readonly host: Host, private readonly catalog: boolean) {
    root.replaceChildren(this.status, this.body);
  }

  async load(message = '') {
    const ticket = ++this.ticket;
    this.body.replaceChildren(skeleton());
    const result = await this.source.calendar(this.simulation);
    if (!this.body.isConnected || ticket !== this.ticket) return;
    this.body.inert = false;
    if (result.kind === 'failed') {
      if (result.failure === 'session-expired') return this.host.lost();
      if (result.failure === 'forbidden') this.host.forbidden();
      this.body.replaceChildren(failurePanel(result.failure, { retry: () => void this.load(), home: this.host.home, login: this.host.login }, result.retryAfterSec));
      return;
    }
    this.body.replaceChildren();
    this.status.textContent = message;
    if (this.catalog) this.rules(result.data);
    else this.dashboard(result.data);
  }

  private save = async (change: Record<string, unknown>, key = this.host.newKey()) => {
    if (this.saving) return;
    this.saving = true;
    this.body.inert = true;
    const result = await this.source.update(change, key);
    this.saving = false;
    if (!this.body.isConnected) return;
    if (result.kind === 'ok') {
      this.host.changed?.();
      return this.load('Đã cập nhật.');
    }
    if (result.kind === 'session-expired') return this.host.lost();
    if (result.kind === 'forbidden') {
      this.root.replaceChildren();
      return this.host.forbidden();
    }
    this.body.inert = ['unknown', 'conflict'].includes(result.kind);
    const retry = secondary('Thử lại');
    retry.onclick = () => void this.save(change, key);
    const reload = secondary('Tải lại');
    reload.onclick = () => void this.load();
    this.status.replaceChildren(h('p', { class: 'message message-error', role: 'alert' }, commandFailureText(result)),
      h('div', { class: 'form-actions' }, result.kind === 'unknown' ? retry : undefined, reload));
    this.status.scrollIntoView({ block: 'nearest' });
  };

  private rules(data: Calendar) {
    const date = h('input', { type: 'date', min: '2000-01-01', max: '2099-12-31', required: true, value: this.simulation });
    const clear = secondary('Thoát mô phỏng');
    clear.onclick = () => { this.simulation = ''; void this.load(); };
    const form = h('form', { class: 'form-actions' }, input('Ngày thành lập dự kiến', date), primary('Mô phỏng lịch'), this.simulation ? clear : undefined);
    form.onsubmit = (e) => { e.preventDefault(); this.simulation = date.value; void this.load(); };
    const search = h('input', { type: 'search', placeholder: 'Tên nghĩa vụ hoặc số thông tư' });
    const group = select(choices(data.rules.map((r) => r.group), 'Tất cả nhóm'));
    const list = h('div', { class: 'cal-list' });
    const agenda = h('div', { class: 'cal-list' });
    const filter = () => {
      const matches = data.rules.filter((r) => (!group.value || group.value === r.group) &&
        [r.title, ...r.sources.map((s) => s.name + ' ' + s.article)].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
      list.replaceChildren(...matches.map((r) => rulePanel(r, data, this.save, !!this.simulation)));
      if (this.simulation) {
        const rows = matches.flatMap((rule) => rule.preview.map((row) => ({ rule, ...row })))
          .sort((a, b) => a.dates.adjusted.localeCompare(b.dates.adjusted));
        agenda.replaceChildren();
        if (!rows.length) agenda.append(h('p', { class: 'hint' }, 'Không có ngày dự kiến cho lựa chọn này.'));
        for (const row of rows) {
          const summary = h('summary', {}, h('strong', {}, dateText(row.dates.adjusted)), h('span', {}, row.rule.title),
            h('span', { class: 'badge badge-wait' }, row.rule.verified && row.rule.applies === 'APPLICABLE' ? 'Dự kiến' : 'Cần xác minh'));
          agenda.append(h('details', { class: 'cal-row' }, summary, h('p', {}, row.rule.guidance), citations(row.rule)));
        }
      }
      if (!matches.length) list.append(emptyPanel('Không có kết quả', 'Thử tên hoặc nhóm khác.'));
    };
    search.oninput = group.onchange = filter;
    this.body.append(form, h('p', { class: 'company-plan' }, this.simulation
      ? 'Lịch mô phỏng năm ' + this.simulation.slice(0, 4) + ' · Chỉ xem các mốc có thể tính theo hồ sơ. Không lưu việc hay gửi nhắc.'
      : 'Bản nháp chỉ để đối chiếu. Mở từng mục để xem điều khoản, nguồn và lịch nhắc.'),
      h('div', { class: 'company-grid' }, input('Tìm quy tắc', search), input('Nhóm nghĩa vụ', group)), ...(this.simulation ? [agenda] : []), h('h2', { class: 'subtitle' }, 'Danh mục nghĩa vụ'), list);
    filter();
  }

  private dashboard(data: Calendar) {
    const tasks = [...data.tasks].sort((a, b) => a.dates.internal.localeCompare(b.dates.internal));
    if (!data.official) this.body.append(h('p', { class: 'company-plan' },
      'Lịch chính thức cần trạng thái đã đăng ký, ngày cấp, MST và tham chiếu giấy chứng nhận. Có thể mô phỏng trong mục Quy tắc.'));
    if (data.alerts.length) {
      const alerts = h('section', { class: 'cal-alerts' }, h('h2', { class: 'subtitle' }, 'Nhắc hạn · ' + data.alerts.length));
      for (const alert of data.alerts) {
        const task = tasks.find((t) => t.key === alert.key);
        if (!task) continue;
        const days = remaining(alert.deadline, data.today);
        const label = days === 0 ? 'Đến hạn hôm nay' : days < 0 ? 'Quá hạn ' + -days + ' ngày' : 'Còn ' + days + ' ngày';
        const open = secondary('Mở việc');
        open.onclick = () => {
          const detail = taskPanel(task, data, this.save);
          detail.open = true;
          focus.replaceChildren(detail);
          detail.scrollIntoView({ block: 'start' });
        };
        const read = secondary('Đã đọc');
        read.onclick = () => void this.save({ kind: 'read', key: task.key, version: task.revision, code: task.rule.code, milestone: alert.milestone });
        alerts.append(h('div', { class: 'form-actions' }, h('strong', {}, label + ' · ' + dateText(alert.deadline)), open, read));
      }
      this.body.append(alerts);
    }
    const focus = h('div', { class: 'cal-focus' });
    this.body.append(focus);
    const verify = data.rules.filter((rule) => rule.applies === 'NEEDS_VERIFICATION' || (!rule.verified && rule.applies === 'APPLICABLE'));
    if (data.official && verify.length) {
      this.body.append(h('details', { class: 'cal-row' }, h('summary', {}, h('strong', {}, 'Quy tắc cần xác minh'), h('span', { class: 'hint' }, 'Xem trong mục Quy tắc'), h('span', { class: 'badge badge-wait' }, String(verify.length))),
        h('ul', {}, ...verify.map((rule) => h('li', {}, rule.title)))));
    }
    if (!tasks.length) {
      this.body.append(emptyPanel('Chưa có công việc', 'Kiểm tra điều kiện áp dụng và ngày hết hạn giấy tờ trong hồ sơ doanh nghiệp.'));
      return;
    }
    this.body.append(h('dl', { class: 'cal-metrics' }, ...numbers(data).map(([name, n]) =>
      h('div', {}, h('dt', { class: 'hint' }, String(name)), h('dd', {}, String(n))))));
    const search = h('input', { type: 'search', placeholder: 'Tên công việc' });
    const period = h('input', { type: 'month' });
    const mode = select({ list: 'Danh sách', month: 'Lịch tháng', year: 'Tổng quan năm' }, 'list');
    const group = select(choices(tasks.map((t) => t.rule.group), 'Tất cả nhóm'));
    const state = select({ '': 'Tất cả trạng thái', overdue: 'Quá hạn', ...STATES });
    const assignee = select(choices(tasks.map((t) => t.assignee), 'Tất cả người phụ trách'));
    const list = h('div', { class: 'cal-list' });
    const render = () => {
      const month = period.value || data.today.slice(0, 7);
      const matches = tasks.filter((t) => (!group.value || group.value === t.rule.group) &&
        (!assignee.value || assignee.value === t.assignee) &&
        (!state.value || state.value === t.state || (state.value === 'overdue' && openWork(t) && t.dates.internal < data.today)) &&
        t.rule.title.toLowerCase().includes(search.value.trim().toLowerCase()) &&
        (mode.value === 'list' && !period.value || t.dates.internal.startsWith(mode.value === 'year' ? month.slice(0, 4) : month)));
      list.replaceChildren();
      if (mode.value === 'list') list.append(...matches.map((t) => taskPanel(t, data, this.save)));
      else {
        const year = mode.value === 'year';
        const grid = h('div', { class: year ? 'cal-year' : 'cal-month' });
        if (!year) for (const name of ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']) grid.append(h('strong', {}, name));
        const length = year ? 12 : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
        const detail = h('div');
        for (let i = 1; i <= length; i++) {
          const prefix = (year ? month.slice(0, 4) : month) + '-' + String(i).padStart(2, '0');
          const subset = matches.filter((t) => t.dates.internal.startsWith(prefix));
          const button = h('button', { type: 'button', disabled: !subset.length, 'aria-label': prefix + ' · ' + subset.length + ' việc' },
            (year ? 'Tháng ' : '') + i, subset.length ? h('strong', {}, String(subset.length)) : undefined);
          if (!year && i === 1) button.style.gridColumnStart = String((new Date(prefix).getUTCDay() + 6) % 7 + 1);
          button.onclick = () => detail.replaceChildren(...subset.map((t) => taskPanel(t, data, this.save)));
          grid.append(button);
        }
        list.append(grid, detail);
      }
      if (!matches.length) list.append(emptyPanel('Không có việc phù hợp', 'Thử đổi kỳ hoặc bộ lọc.'));
    };
    for (const el of [mode, group, state, assignee]) el.onchange = render;
    search.oninput = render;
    period.onchange = render;
    mode.onchange = () => { if (!period.value && mode.value !== 'list') period.value = data.today.slice(0, 7); render(); };
    this.body.append(h('div', { class: 'cal-filters' }, input('Cách xem', mode), input('Kỳ (xóa để xem tất cả)', period),
      input('Tìm kiếm', search), input('Nhóm', group), input('Trạng thái', state), input('Phụ trách', assignee)), list);
    render();
  }
}
