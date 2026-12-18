import { ComplianceSource } from '../core/compliance-api.js';
import { dateText } from '../core/calendar.js';
import { commandFailureText } from '../core/commands.js';
import { displayValue, Indicator, ManagementReport, preset, ReportDates, ReportFormat } from '../core/compliance-report.js';
import type { Host } from './compliance-view.js';
import { input, select } from './calendar-detail.js';
import { formatDateTime, h, primary, secondary } from './dom.js';
import { failurePanel, skeleton } from './states.js';

function download(report: ManagementReport, format: ReportFormat, source: string) {
  const bytes = Uint8Array.from(atob(source), (char) => char.charCodeAt(0));
  const type = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const filename = '11Ship-' + report.from + '-' + report.to + '.' + format;
  h('a', { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function indicator(row: Indicator) {
  return h('div', { class: 'cr-line' },
    h('dt', {}, h('strong', {}, row.label), h('p', { class: 'hint' }, row.note)),
    h('dd', {}, h('span', { class: row.value === null ? 'badge badge-wait' : '' }, displayValue(row)),
      row.value !== null && row.check ? h('span', { class: 'badge badge-wait' }, 'Cần đối chiếu') : undefined));
}

export class ComplianceReportView {
  private readonly panel = h('div', { class: 'company-body cr-panel' });
  private readonly status = h('div', { role: 'status', class: 'hint' });
  private busy = false;

  constructor(root: HTMLElement, private readonly source: ComplianceSource, private readonly host: Host, private readonly today: string) {
    root.replaceChildren(this.status, this.panel);
  }

  async load(dates?: ReportDates, mode = 'month') {
    if (this.busy) return;
    this.busy = true;
    this.status.replaceChildren();
    this.panel.replaceChildren(skeleton());
    const result = await this.source.report(dates);
    this.busy = false;
    if (!this.panel.isConnected) return;
    if (result.kind === 'failed') {
      if (result.failure === 'session-expired') return this.host.lost();
      if (result.failure === 'forbidden') this.host.forbidden();
      this.panel.replaceChildren(failurePanel(result.failure, { ...this.host, retry: () => void this.load(dates, mode) }, result.retryAfterSec));
      return;
    }
    this.render(result.data, mode);
  }

  private render(data: ManagementReport, mode: string) {
    const period = select({ month: 'Tháng này', previous: 'Tháng trước', quarter: 'Quý này', year: 'Năm nay', lastYear: 'Năm trước', custom: 'Tùy chọn' }, mode);
    const control = (value: string) => h('input', { type: 'date', min: '2020-01-01', max: this.today, value, required: true });
    const from = control(data.from);
    const to = control(data.to);
    const filter = h('form', { class: 'cr-period' }, input('Kỳ báo cáo', period), input('Từ ngày', from), input('Đến ngày', to), primary('Xem báo cáo'));
    const actions = h('div', { class: 'form-actions' });
    const changed = () => {
      const dirty = data.from !== from.value || data.to !== to.value;
      actions.inert = dirty;
      actions.querySelectorAll('button').forEach((button) => { button.disabled = dirty; });
      this.status.textContent = dirty ? 'Chọn Xem báo cáo để áp dụng kỳ mới trước khi xuất.' : '';
      to.setCustomValidity('');
    };
    period.onchange = () => {
      if (period.value !== 'custom') {
        const dates = preset(period.value, this.today);
        from.value = dates.from;
        to.value = dates.to;
      }
      changed();
    };
    from.oninput = to.oninput = () => { period.value = 'custom'; changed(); };
    filter.onsubmit = (event) => {
      event.preventDefault();
      if (from.value > to.value || to.valueAsNumber - from.valueAsNumber >= 366 * 86400000) {
        to.setCustomValidity('Chọn khoảng thời gian từ 1 đến 366 ngày.');
        to.reportValidity();
        return;
      }
      void this.load({ from: from.value, to: to.value }, period.value);
    };
    if (data.can_export) {
      for (const format of ['xlsx', 'csv'] as const) {
        const button = secondary(format === 'xlsx' ? 'Xuất Excel' : 'Xuất CSV');
        button.onclick = () => void this.export(data, format);
        actions.append(button);
      }
    }
    const head = h('div', { class: 'content-head doc-head' },
      h('div', {}, h('h2', { class: 'subtitle' }, dateText(data.from) + ' – ' + dateText(data.to)),
        h('p', { class: 'hint' }, 'Giờ Việt Nam · Cập nhật ' + formatDateTime(data.generated_at))), actions);
    const rows = data.sections.flatMap((section) => section.rows);
    const highlights = ['created', 'completed', 'gmv', 'matched_amount'];
    const metrics = h('dl', { class: 'cal-metrics cr-metrics' });
    for (const key of highlights) {
      const row = rows.find((r) => r.key === key);
      if (row) metrics.append(h('div', {}, h('dt', { class: 'hint' }, row.label), h('dd', {}, displayValue(row))));
    }
    const category = select({ all: 'Tất cả nhóm', ...Object.fromEntries(data.sections.map((group) => [group.title, group.title])) }, 'all');
    const onlyChecks = h('input', { type: 'checkbox' });
    const groups = h('div', { class: 'company-body' });
    const label = h('span', {});
    const show = () => {
      const selected = data.sections.filter((group) => category.value === 'all' || category.value === group.title);
      const count = selected.flatMap((group) => group.rows).filter((row) => row.check).length;
      label.textContent = 'Chỉ xem mục cần đối chiếu (' + count + ')';
      groups.replaceChildren();
      for (const group of selected) {
        const visible = group.rows.filter((row) => !onlyChecks.checked || row.check);
        if (!visible.length) continue;
        groups.append(h('section', { class: 'company-group' }, h('h3', { class: 'subtitle' }, group.title),
          h('dl', {}, ...visible.map(indicator))));
      }
      if (!groups.childElementCount) groups.append(h('p', { class: 'hint' }, 'Nhóm này không có mục cần đối chiếu.'));
    };
    category.onchange = onlyChecks.onchange = show;
    show();
    const hasActivity = rows.some((row) => row.value !== null && row.value !== '0');
    this.panel.replaceChildren(filter, head, metrics,
      h('p', { class: 'company-plan' }, (hasActivity ? '' : 'Chưa có phát sinh trong kỳ. ') +
        'Báo cáo nội bộ. GMV là tiền món của đơn hoàn thành. Doanh thu công ty cần đối chiếu riêng. Tệp xuất gồm tất cả chỉ tiêu trong kỳ.'),
      h('div', { class: 'cr-filters' }, input('Nhóm chỉ tiêu', category),
        h('label', { class: 'cr-check' }, onlyChecks, label)), groups);
  }

  private async export(report: ManagementReport, format: ReportFormat, key = this.host.newKey()) {
    if (this.busy) return;
    this.busy = this.panel.inert = true;
    this.status.textContent = 'Đang kiểm tra dữ liệu và tạo tệp…';
    const result = await this.source.exportReport(report, format, key);
    this.busy = this.panel.inert = false;
    if (!this.panel.isConnected) return;
    if (result.kind === 'ok' && 'data' in result && typeof result.data === 'string') {
      download(report, format, result.data);
      this.status.textContent = 'Đã gửi tệp ' + format.toUpperCase() + ' đến trình duyệt.';
      return;
    }
    if (result.kind === 'session-expired') return this.host.lost();
    if (result.kind === 'forbidden') return this.load({ from: report.from, to: report.to }, 'custom');
    if (result.kind === 'conflict') {
      this.status.textContent = 'Dữ liệu đã thay đổi. Chọn Xem báo cáo để cập nhật trước khi xuất.';
      return;
    }
    this.status.textContent = commandFailureText(result) ?? 'Không thể xuất báo cáo.';
    if (result.kind === 'unknown') {
      const retry = secondary('Thử lại');
      retry.onclick = () => void this.export(report, format, key);
      this.status.append(retry);
    }
  }
}
