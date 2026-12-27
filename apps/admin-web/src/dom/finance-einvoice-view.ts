import { FinanceOutcome, FinanceRead, FinanceRights, formatVndAmount, FINANCE_FORBIDDEN_MESSAGE, FINANCE_RATE_LIMITED_MESSAGE, FINANCE_UNKNOWN_MESSAGE, shortId } from '../core/finance-admin.js';
import {
  BUYER_LABEL,
  canRecheck,
  canRecord,
  canResend,
  checkReason,
  checkReasonText,
  checkRecord,
  DISPLAY_LABEL,
  displayState,
  EinvoiceActionOutcome,
  EinvoiceCheckReport,
  EinvoiceDetail,
  EinvoiceDisplay,
  EinvoicePage,
  EinvoiceQuery,
  EinvoiceRow,
  EinvoiceSource,
  EINVOICE_FILTERS,
  EINVOICE_FILTER_LABEL,
  EINVOICE_KINDS,
  EINVOICE_KIND_LABEL,
  EINVOICE_RELOAD_CODES,
  einvoiceMessage,
  EinvoiceFilter,
  EinvoiceKind,
  errorText,
  NOTE_MAX,
  RECHECK_RESULT_TEXT,
  REASON_MAX,
  safePdfUrl,
} from '../core/finance-einvoice.js';
import { formatRoute, Route } from '../core/routes.js';
import { DialogHandle, openDialog } from './dialog.js';
import { h, primary, secondary, setMessage } from './dom.js';
import { cell, Column, definition, noticeBlock, pageHead, readPanel, sessionGone, tableCard, when } from './finance-admin-view.js';
import { icon } from './icons.js';
import { emptyPanel, skeleton } from './states.js';

export interface EinvoiceHost {
  readonly source: EinvoiceSource;
  readonly newKey: () => string;
  readonly onSessionLost: () => void;
  readonly onForbidden: () => void;
  readonly go: (route: Route) => void;
  readonly login: () => void;
  readonly home: () => void;
  readonly rights: () => FinanceRights;
  readonly now: () => number;
  readonly dialogHost?: HTMLElement;
}

const BADGE: Record<EinvoiceDisplay, string> = {
  PENDING: 'badge badge-wait',
  SENDING: 'badge badge-wait',
  ISSUED: 'badge badge-ok',
  FAILED: 'badge badge-lock',
  MANUAL: 'badge badge-lock',
  RECORDED: 'badge badge-ok',
  UNKNOWN: 'badge',
};

function stateBadge(row: Pick<EinvoiceRow, 'state' | 'paidAt'>, nowMs: number): HTMLElement {
  const display = displayState(row, nowMs);
  const label = display === 'UNKNOWN' ? `${DISPLAY_LABEL.UNKNOWN} (${row.state.slice(0, 24)})` : DISPLAY_LABEL[display];
  return h('span', { class: BADGE[display] }, label);
}

function navigate(host: Pick<EinvoiceHost, 'go'>, route: Route): (event: MouseEvent) => void {
  return (event) => {
    if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      host.go(route);
    }
  };
}

export function pdfLink(url: string | null): HTMLElement | string {
  const safe = safePdfUrl(url);
  if (safe === undefined) {
    return '—';
  }
  const link = h('a', { href: safe, target: '_blank', rel: 'noopener noreferrer', class: 'table-link' }, icon('file', 14), 'Xem PDF');
  return link;
}

export function environmentBadge(environment: string | null): HTMLElement | undefined {
  if (environment === null) {
    return undefined;
  }
  return environment === 'SANDBOX'
    ? h('span', { class: 'badge badge-wait einvoice-env' }, 'THỬ NGHIỆM — hóa đơn không có giá trị thật')
    : h('span', { class: 'badge badge-ok' }, 'Môi trường thật');
}

export function ownerText(row: Pick<EinvoiceRow, 'kind' | 'ownerName' | 'topupId'>): string {
  return `${EINVOICE_KIND_LABEL[row.kind]}: ${row.ownerName ?? `(không rõ, mã ${shortId(row.topupId)})`}`;
}

export function checkPanel(report: EinvoiceCheckReport): HTMLElement {
  const environment = environmentBadge(report.environment);
  return h(
    'div',
    { class: report.ok ? 'detail-block einvoice-check einvoice-check-ok' : 'detail-block einvoice-check einvoice-check-bad', role: 'status' },
    h('h2', { class: 'subtitle' }, report.ok ? 'Kết nối SePay đạt' : 'Kết nối SePay chưa đạt'),
    report.ok ? undefined : h('p', { class: 'message message-warning' }, checkReasonText(report.reason)),
    definition([
      ['Môi trường', environment ?? 'Chưa xác định'],
      ['Tài khoản SePay', report.accountActive === null ? 'Chưa kiểm tra được' : report.accountActive ? 'Đang hoạt động' : 'Không hoạt động'],
      ['Ngày thuế chấp thuận', report.taxApprovedDate ?? '—'],
      ['Ký hiệu hóa đơn', report.invoiceSeries ?? '—'],
      ['Hạn mức còn lại', report.quotaRemaining === null ? '—' : String(report.quotaRemaining)],
    ]),
  );
}

interface ActionSpec {
  readonly title: string;
  readonly description: string;
  readonly fields: readonly HTMLElement[];
  readonly confirmLabel: string;
  readonly build: () => (() => Promise<EinvoiceActionOutcome>) | undefined;
  readonly done: (outcome: Extract<EinvoiceActionOutcome, { kind: 'ok' }>) => void;
  readonly reload: (text: string) => void;
}

export class ActionRunner {
  #dialog: DialogHandle | undefined;
  #busy = false;
  #alive = true;

  constructor(private readonly host: EinvoiceHost) {}

  dispose(): void {
    this.#alive = false;
    this.#dialog?.close();
    this.#dialog = undefined;
  }

  open(spec: ActionSpec): void {
    if (this.#dialog !== undefined) {
      return;
    }
    const error = h('p', { class: 'message message-error', role: 'alert', hidden: true });
    const go = primary(spec.confirmLabel, 'button');
    const cancel = secondary('Quay lại');
    let retry: (() => Promise<EinvoiceActionOutcome>) | undefined;
    const lock = (locked: boolean): void => {
      for (const control of spec.fields.flatMap((field) => [...field.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')])) {
        control.disabled = locked;
      }
    };
    this.#dialog = openDialog({
      title: spec.title,
      description: spec.description,
      body: [...spec.fields, error],
      actions: [cancel, go],
      onDismiss: () => this.#close(),
      ...(this.host.dialogHost === undefined ? {} : { host: this.host.dialogHost }),
    });
    cancel.addEventListener('click', () => this.#close());
    go.addEventListener('click', () => {
      if (this.#busy) {
        return;
      }
      const send = retry ?? spec.build();
      if (send === undefined) {
        return;
      }
      this.#busy = true;
      go.disabled = true;
      cancel.disabled = true;
      lock(true);
      void send().then((outcome) => {
        this.#busy = false;
        if (!this.#alive) {
          return;
        }
        go.disabled = false;
        cancel.disabled = false;
        if (sessionGone(outcome as FinanceOutcome, this.host)) {
          return;
        }
        if (outcome.kind === 'ok') {
          this.#close();
          spec.done(outcome);
          return;
        }
        if (outcome.kind === 'unknown') {
          retry = send;
          go.textContent = 'Gửi lại cùng lệnh';
          setMessage(error, FINANCE_UNKNOWN_MESSAGE);
          return;
        }
        retry = undefined;
        if (outcome.kind === 'conflict' || (outcome.kind === 'refused' && EINVOICE_RELOAD_CODES.includes(outcome.code))) {
          this.#close();
          spec.reload(einvoiceMessage(outcome.kind === 'conflict' ? outcome.code : outcome.code));
          return;
        }
        lock(false);
        setMessage(error, outcome.kind === 'refused' ? einvoiceMessage(outcome.code) : outcome.kind === 'forbidden' ? FINANCE_FORBIDDEN_MESSAGE : outcome.kind === 'rate-limited' ? FINANCE_RATE_LIMITED_MESSAGE : 'Chức năng chưa được nối với máy chủ.');
      });
    });
  }

  #close(): void {
    this.#dialog?.close();
    this.#dialog = undefined;
  }
}

export function labelled(label: string, id: string, control: HTMLElement, hint?: string): { readonly element: HTMLElement; readonly error: HTMLElement } {
  const error = h('p', { class: 'hint', role: 'alert', hidden: true });
  return { element: h('div', { class: 'field' }, h('label', { for: id, class: 'label' }, label), h('div', { class: 'input-wrap' }, control), hint === undefined ? undefined : h('p', { class: 'hint' }, hint), error), error };
}

export const reasonInput = (): HTMLInputElement => h('input', { id: 'einvoice-reason', class: 'input', type: 'text', autocomplete: 'off', maxlength: String(REASON_MAX) });

export function recordForm(host: EinvoiceHost, withTarget: boolean, fixedKind?: EinvoiceKind): { readonly fields: readonly HTMLElement[]; readonly read: () => ReturnType<typeof checkRecord> } {
  const topup = h('input', { id: 'record-topup', class: 'input', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: '36' });
  const kind = h('select', { id: 'record-kind', class: 'select' }, h('option', { value: '' }, 'Chọn loại'), ...EINVOICE_KINDS.map((item) => h('option', { value: item }, EINVOICE_KIND_LABEL[item])));
  const series = h('input', { id: 'record-series', class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '16' });
  const number = h('input', { id: 'record-number', class: 'input', type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', maxlength: '32' });
  const date = h('input', { id: 'record-date', class: 'input', type: 'date' });
  const note = h('input', { id: 'record-note', class: 'input', type: 'text', autocomplete: 'off', maxlength: String(NOTE_MAX) });
  const reason = reasonInput();
  const rows = {
    topupId: labelled('Mã lần nạp', 'record-topup', topup, 'Lấy từ màn hình chi tiết lần nạp hoặc từ khách.'),
    kind: labelled('Loại', 'record-kind', kind),
    series: labelled('Ký hiệu hóa đơn', 'record-series', series, 'Ví dụ C26TSE.'),
    number: labelled('Số hóa đơn', 'record-number', number, 'Giữ nguyên số 0 ở đầu.'),
    date: labelled('Ngày hóa đơn', 'record-date', date),
    note: labelled('Ghi chú (không bắt buộc)', 'record-note', note),
    reason: labelled('Lý do', 'einvoice-reason', reason, 'Ghi vào nhật ký, không nhập thông tin cá nhân của khách.'),
  };
  return {
    fields: [...(withTarget ? [rows.topupId.element, rows.kind.element] : []), rows.series.element, rows.number.element, rows.date.element, rows.note.element, rows.reason.element],
    read: () => {
      const checked = checkRecord({ topupId: topup.value, kind: fixedKind ?? kind.value, series: series.value, number: number.value, date: date.value, note: note.value, reason: reason.value }, host.now(), withTarget);
      for (const key of ['topupId', 'kind', 'series', 'number', 'date', 'note', 'reason'] as const) {
        setMessage(rows[key].error, withTarget || (key !== 'topupId' && key !== 'kind') ? checked.errors[key] : undefined);
      }
      return checked;
    },
  };
}

export class EinvoiceListView {
  readonly #results: HTMLElement;
  readonly #notice = noticeBlock('einvoice-notice', 'warning');
  readonly #status = h('div', { class: 'einvoice-status' });
  readonly #checkOut = h('div', { class: 'einvoice-check-out' });
  readonly #runner: ActionRunner;
  #items: readonly EinvoiceRow[] = [];
  #cursor: string | null = null;
  #attention = 0;
  #environment: string | null = null;
  #switch: boolean | undefined;
  #latest = 0;
  #alive = true;
  #loadingMore = false;
  #checking = false;
  #tabs: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: EinvoiceHost,
    private readonly query: EinvoiceQuery,
  ) {
    this.#runner = new ActionRunner(host);
    const system = host.rights().role === 'SYSTEM';
    const refresh = h('button', { type: 'button', class: 'btn btn-secondary btn-inline' }, icon('refresh', 18), 'Làm mới');
    refresh.addEventListener('click', () => void this.load());
    const actions: HTMLElement[] = [];
    if (system) {
      const check = secondary('Kiểm tra kết nối SePay');
      check.classList.add('btn-inline');
      check.addEventListener('click', () => void this.#check(check));
      const record = secondary('Ghi hóa đơn cho lần nạp chưa có');
      record.classList.add('btn-inline');
      record.addEventListener('click', () => this.#recordNew());
      actions.push(check, record);
    }
    this.#tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Trạng thái hóa đơn' });
    this.#results = h('div', { class: 'results' });
    root.replaceChildren(
      h(
        'section',
        { class: 'content content-wide', 'aria-labelledby': 'einvoices-title' },
        pageHead('Hóa đơn điện tử', 'Hóa đơn xuất cho các lần nạp tiền qua SePay. Hệ thống tự xuất; màn này để theo dõi và xử lý các hóa đơn bị kẹt.', 'einvoices-title', refresh),
        h('div', { class: 'einvoice-actions' }, ...actions),
        this.#status,
        this.#checkOut,
        h('div', { class: 'toolbar toolbar-filters' }, this.#tabs),
        this.#filterBar(),
        this.#notice.element,
        this.#results,
      ),
    );
    this.#drawTabs();
    this.#drawStatus();
  }

  dispose(): void {
    this.#alive = false;
    this.#runner.dispose();
    this.#items = [];
    this.#cursor = null;
    this.root.replaceChildren();
  }

  #drawTabs(): void {
    const all = h('button', { type: 'button', role: 'tab', class: `tab${this.query.status === undefined ? ' tab-active' : ''}`, 'aria-selected': this.query.status === undefined ? 'true' : 'false' }, 'Tất cả');
    all.addEventListener('click', () => this.host.go({ name: 'finance-einvoices', ...this.#keep({ status: undefined }) }));
    this.#tabs.replaceChildren(
      all,
      ...EINVOICE_FILTERS.map((item) => {
        const label = item === 'ATTENTION' && this.#attention > 0 ? `${EINVOICE_FILTER_LABEL[item]} (${this.#attention})` : EINVOICE_FILTER_LABEL[item];
        const tab = h('button', { type: 'button', role: 'tab', class: `tab${this.query.status === item ? ' tab-active' : ''}`, 'aria-selected': this.query.status === item ? 'true' : 'false' }, label);
        tab.addEventListener('click', () => this.host.go({ name: 'finance-einvoices', ...this.#keep({ status: item }) }));
        return tab;
      }),
    );
  }

  #keep(change: { status?: EinvoiceFilter | undefined }): Omit<Extract<Route, { name: 'finance-einvoices' }>, 'name'> {
    const next = { ...this.query, ...change };
    return {
      ...(next.status === undefined ? {} : { status: next.status }),
      ...(next.kind === undefined ? {} : { kind: next.kind }),
      ...(next.from === undefined ? {} : { from: next.from }),
      ...(next.to === undefined ? {} : { to: next.to }),
      ...(next.q === undefined ? {} : { q: next.q }),
    };
  }

  #filterBar(): HTMLElement {
    const kind = h('select', { id: 'einvoice-kind', class: 'select', 'aria-label': 'Loại' }, h('option', { value: '' }, 'Mọi loại'), ...EINVOICE_KINDS.map((item) => h('option', { value: item }, EINVOICE_KIND_LABEL[item])));
    kind.value = this.query.kind ?? '';
    const from = h('input', { id: 'einvoice-from', class: 'date-input', type: 'date', 'aria-label': 'Từ ngày nạp' });
    from.value = this.query.from ?? '';
    const to = h('input', { id: 'einvoice-to', class: 'date-input', type: 'date', 'aria-label': 'Đến ngày nạp' });
    to.value = this.query.to ?? '';
    const q = h('input', { id: 'einvoice-q', class: 'search-input', type: 'search', placeholder: 'Số hóa đơn hoặc mã lần nạp', autocomplete: 'off', maxlength: '64', 'aria-label': 'Tìm theo số hóa đơn hoặc mã lần nạp' });
    q.value = this.query.q ?? '';
    const apply = primary('Lọc', 'button');
    const clear = secondary('Xóa lọc');
    const error = h('p', { class: 'hint', role: 'alert', hidden: true });
    const submit = (): void => {
      const text = q.value.trim();
      if (text !== '' && !/^[0-9]{1,32}$/.test(text) && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) {
        setMessage(error, 'Nhập số hóa đơn (chỉ chữ số) hoặc đúng mã lần nạp.');
        return;
      }
      if (from.value !== '' && to.value !== '' && from.value > to.value) {
        setMessage(error, 'Ngày bắt đầu phải trước ngày kết thúc.');
        return;
      }
      setMessage(error, undefined);
      this.host.go({
        name: 'finance-einvoices',
        ...(this.query.status === undefined ? {} : { status: this.query.status }),
        ...(kind.value === 'shipper' || kind.value === 'shop' ? { kind: kind.value as EinvoiceKind } : {}),
        ...(from.value === '' ? {} : { from: from.value }),
        ...(to.value === '' ? {} : { to: to.value }),
        ...(text === '' ? {} : { q: text.toLowerCase() }),
      });
    };
    apply.addEventListener('click', submit);
    q.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    clear.addEventListener('click', () => this.host.go({ name: 'finance-einvoices', ...(this.query.status === undefined ? {} : { status: this.query.status }) }));
    return h('div', { class: 'toolbar toolbar-filters einvoice-filters' }, kind, from, to, q, apply, clear, error);
  }

  #drawStatus(): void {
    const system = this.host.rights().role === 'SYSTEM';
    const environment = environmentBadge(this.#environment);
    const state = this.#switch === undefined ? undefined : h('span', { class: this.#switch ? 'badge badge-ok' : 'badge badge-lock' }, this.#switch ? 'Công tắc tự xuất hóa đơn: đang BẬT' : 'Công tắc tự xuất hóa đơn: đang TẮT');
    const link = system ? h('a', { href: formatRoute({ name: 'config' }), class: 'table-link' }, 'Bật hoặc tắt ở Cấu hình tập trung') : undefined;
    link?.addEventListener('click', navigate(this.host, { name: 'config' }));
    this.#status.replaceChildren(...[environment, state, link].filter((item): item is HTMLElement => item !== undefined));
  }

  async #check(button: HTMLButtonElement): Promise<void> {
    if (this.#checking) {
      return;
    }
    this.#checking = true;
    button.disabled = true;
    this.#checkOut.replaceChildren(h('div', { class: 'detail-block' }, skeleton()));
    const read = await this.host.source.check();
    this.#checking = false;
    button.disabled = false;
    if (!this.#alive || sessionGone(read, this.host)) {
      return;
    }
    this.#checkOut.replaceChildren(read.kind === 'ready' ? checkPanel(read.data) : h('div', { class: 'detail-block' }, readPanel(read, this.host, () => void this.#check(button))));
  }

  #recordNew(): void {
    const form = recordForm(this.host, true);
    this.#runner.open({
      title: 'Ghi hóa đơn làm tay cho lần nạp chưa có',
      description: 'Dùng cho lần nạp chưa có hóa đơn trong danh sách (ví dụ nạp lúc công tắc tắt). Chỉ ghi lại hóa đơn bạn đã xuất tay trên cổng SePay; không tạo hóa đơn mới. Mỗi lần nạp chỉ ghi một hóa đơn.',
      fields: form.fields,
      confirmLabel: 'Ghi hóa đơn',
      build: () => {
        const checked = form.read();
        const ready = checked.ready;
        if (ready === undefined) {
          return undefined;
        }
        const key = this.host.newKey();
        return () => this.host.source.record({ ...ready, key });
      },
      done: () => {
        this.#notice.set('Đã ghi hóa đơn làm tay.');
        void this.load();
      },
      reload: (text) => {
        this.#notice.set(text);
        void this.load();
      },
    });
  }

  async load(): Promise<void> {
    this.#latest += 1;
    const token = this.#latest;
    this.#items = [];
    this.#cursor = null;
    this.#draw({ kind: 'loading' });
    void this.host.source.switchState().then((read) => {
      if (this.#alive && token === this.#latest && read.kind === 'ready') {
        this.#switch = read.data;
        this.#drawStatus();
      }
    });
    const read = await this.host.source.list(this.query, null);
    if (!this.#alive || token !== this.#latest || sessionGone(read, this.host)) {
      return;
    }
    if (read.kind === 'ready') {
      this.#apply(read.data);
      this.#items = read.data.items;
      this.#draw(read.data.items.length === 0 ? { kind: 'empty' } : { kind: 'rows' });
      return;
    }
    this.#draw({ kind: 'read', read });
  }

  #apply(page: EinvoicePage): void {
    this.#cursor = page.nextCursor;
    this.#attention = page.attentionCount;
    this.#environment = page.environment;
    this.#drawTabs();
    this.#drawStatus();
  }

  async #more(): Promise<void> {
    if (this.#cursor === null || this.#loadingMore) {
      return;
    }
    this.#loadingMore = true;
    const token = this.#latest;
    this.#draw({ kind: 'rows' });
    const read = await this.host.source.list(this.query, this.#cursor);
    this.#loadingMore = false;
    if (!this.#alive || token !== this.#latest || sessionGone(read, this.host)) {
      return;
    }
    if (read.kind === 'ready') {
      this.#items = [...this.#items, ...read.data.items];
      this.#apply(read.data);
      this.#draw({ kind: 'rows' });
      return;
    }
    if (read.kind === 'failed' && read.failure !== 'forbidden') {
      this.#notice.set('Không tải thêm được. Danh sách đã được tải lại từ đầu.');
      void this.load();
      return;
    }
    this.#draw({ kind: 'read', read });
  }

  #draw(state: { kind: 'loading' } | { kind: 'empty' } | { kind: 'rows' } | { kind: 'read'; read: Exclude<FinanceRead<unknown>, { kind: 'ready' }> }): void {
    const columns: readonly Column[] = [{ label: 'Ngày nạp' }, { label: 'Người nạp' }, { label: 'Số tiền', end: true }, { label: 'Người mua' }, { label: 'Trạng thái' }, { label: 'Số hóa đơn' }, { label: 'PDF' }, { label: '', end: true }];
    const caption = 'Hóa đơn điện tử';
    switch (state.kind) {
      case 'loading':
        this.#results.replaceChildren(tableCard(caption, columns, { panel: skeleton() }));
        return;
      case 'empty':
        this.#results.replaceChildren(tableCard(caption, columns, { panel: emptyPanel('Không có hóa đơn', 'Không có hóa đơn nào khớp bộ lọc này.') }));
        return;
      case 'read':
        this.#results.replaceChildren(tableCard(caption, columns, { panel: readPanel(state.read, this.host, () => void this.load()) }));
        return;
      case 'rows': {
        const now = this.host.now();
        const rows = this.#items.map((item) => {
          const open = h('a', { href: formatRoute({ name: 'finance-einvoice', id: item.topupId }), class: 'table-link' }, 'Xem');
          open.addEventListener('click', navigate(this.host, { name: 'finance-einvoice', id: item.topupId }));
          return h(
            'tr',
            {},
            cell('Ngày nạp', when(item.paidAt)),
            cell('Người nạp', h('span', { class: 'einvoice-owner', title: ownerText(item) }, ownerText(item))),
            cell('Số tiền', formatVndAmount(item.amountVnd)),
            cell('Người mua', BUYER_LABEL[item.buyerType]),
            cell('Trạng thái', stateBadge(item, now)),
            cell('Số hóa đơn', item.invoiceNumber === null ? '—' : h('code', {}, item.invoiceNumber)),
            cell('PDF', pdfLink(item.pdfUrl)),
            cell('', open),
          );
        });
        const children: HTMLElement[] = [tableCard(caption, columns, { rows })];
        if (this.#cursor !== null) {
          const more = secondary(this.#loadingMore ? 'Đang tải…' : 'Tải thêm');
          more.disabled = this.#loadingMore;
          more.addEventListener('click', () => void this.#more());
          children.push(h('div', { class: 'load-more' }, more));
        }
        this.#results.replaceChildren(...children);
        return;
      }
    }
  }
}

export class EinvoiceDetailView {
  readonly #body: HTMLElement;
  readonly #notice = noticeBlock('einvoice-detail-notice', 'warning');
  readonly #runner: ActionRunner;
  #detail: EinvoiceDetail | undefined;
  #latest = 0;
  #alive = true;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: EinvoiceHost,
    private readonly id: string,
  ) {
    this.#runner = new ActionRunner(host);
    const back = h('a', { href: formatRoute({ name: 'finance-einvoices' }), class: 'btn btn-secondary btn-inline' }, 'Về danh sách hóa đơn');
    back.addEventListener('click', navigate(host, { name: 'finance-einvoices' }));
    this.#body = h('div', { class: 'results' });
    root.replaceChildren(h('section', { class: 'content content-wide', 'aria-labelledby': 'einvoice-title' }, pageHead('Chi tiết hóa đơn', 'Thông tin hóa đơn của một lần nạp. Số định danh và email người mua được che.', 'einvoice-title', back), this.#notice.element, this.#body));
  }

  dispose(): void {
    this.#alive = false;
    this.#runner.dispose();
    this.#detail = undefined;
    this.root.replaceChildren();
  }

  async load(): Promise<void> {
    this.#latest += 1;
    const token = this.#latest;
    this.#body.replaceChildren(h('div', { class: 'detail-block' }, skeleton()));
    const read = await this.host.source.detail(this.id);
    if (!this.#alive || token !== this.#latest || sessionGone(read, this.host)) {
      return;
    }
    if (read.kind !== 'ready') {
      this.#detail = undefined;
      this.#body.replaceChildren(h('div', { class: 'detail-block' }, readPanel(read, this.host, () => void this.load())));
      return;
    }
    this.#detail = read.data;
    this.#draw(read.data);
  }

  #draw(detail: EinvoiceDetail): void {
    const now = this.host.now();
    const display = displayState(detail, now);
    const hint = display === 'ISSUED' || display === 'RECORDED' ? undefined : display === 'MANUAL' && detail.state === 'PENDING' ? errorText(detail.errorCode) ?? 'Đã qua ngày nạp mà hóa đơn chưa được gửi. Xuất tay trên cổng SePay rồi ghi hóa đơn làm tay.' : errorText(detail.errorCode);
    const buyer = detail.buyer;
    const buyerRows: ReadonlyArray<readonly [string, string | HTMLElement]> =
      buyer === null
        ? [['Người mua', `${BUYER_LABEL.consumer} (khách không nhập thông tin người mua)`]]
        : [
            ['Người mua', BUYER_LABEL[buyer.type]],
            ['Tên', buyer.name],
            ['Địa chỉ', buyer.address],
            buyer.type === 'personal' ? ['Số định danh (đã che)', buyer.nationalIdMasked ?? '—'] : ['Mã số thuế', buyer.taxCode ?? '—'],
            ['Email (đã che)', buyer.emailMasked ?? '—'],
          ];
    const children: HTMLElement[] = [];
    if (hint !== undefined) {
      children.push(h('p', { class: 'message message-warning einvoice-hint', role: 'status' }, hint));
    }
    children.push(
      h(
        'div',
        { class: 'detail-block' },
        definition([
          ['Trạng thái', stateBadge(detail, now)],
          ['Mã lần nạp', h('code', {}, detail.topupId)],
          ['Người nạp', h('span', { class: 'einvoice-owner' }, ownerText(detail))],
          ['Số tiền', formatVndAmount(detail.amountVnd)],
          ['Ngày nạp', when(detail.paidAt)],
          ['Số hóa đơn', detail.invoiceNumber ?? '—'],
          ...(detail.state === 'RECORDED' ? ([['Ký hiệu hóa đơn', detail.invoiceSeries ?? '—'], ['Ngày hóa đơn', detail.invoiceDate ?? '—'], ['Ghi chú ghi tay', detail.manualNote ?? '—']] as const) : []),
          ['PDF', pdfLink(detail.pdfUrl)],
          ['Số lần thử', String(detail.attempts)],
          ['Gửi SePay lúc', when(detail.sentAt)],
          ['Cập nhật lúc', when(detail.updatedAt)],
          ['Mã theo dõi SePay', detail.trackingCode ?? '—'],
          ['Mã lỗi', detail.errorCode ?? '—'],
        ]),
      ),
      h('div', { class: 'detail-block' }, h('h2', { class: 'subtitle' }, 'Người mua trên hóa đơn'), definition(buyerRows)),
      this.#actions(detail, now),
    );
    this.#body.replaceChildren(...children);
  }

  #actions(detail: EinvoiceDetail, now: number): HTMLElement {
    if (this.host.rights().role !== 'SYSTEM') {
      return h('div', { class: 'detail-block' }, h('p', { class: 'hint' }, 'Chỉ SYSTEM được kiểm tra lại, gửi lại hoặc ghi hóa đơn làm tay.'));
    }
    const buttons: HTMLElement[] = [];
    if (canRecheck(detail)) {
      const button = secondary('Kiểm tra lại');
      button.classList.add('btn-inline');
      button.addEventListener('click', () => this.#recheck(detail));
      buttons.push(button);
    }
    if (canResend(detail, now)) {
      const button = secondary('Gửi lại');
      button.classList.add('btn-inline');
      button.addEventListener('click', () => this.#resend(detail));
      buttons.push(button);
    }
    if (canRecord(detail, now)) {
      const button = secondary('Ghi hóa đơn làm tay');
      button.classList.add('btn-inline');
      button.addEventListener('click', () => this.#record(detail));
      buttons.push(button);
    }
    if (buttons.length === 0) {
      return h('div', { class: 'detail-block' }, h('p', { class: 'hint' }, 'Hóa đơn ở trạng thái này không cần thao tác.'));
    }
    return h('div', { class: 'detail-block' }, h('h2', { class: 'subtitle' }, 'Thao tác'), h('div', { class: 'detail-actions' }, ...buttons));
  }

  #finish(text: string | undefined): (outcome: Extract<EinvoiceActionOutcome, { kind: 'ok' }>) => void {
    return (outcome) => {
      void this.load().then(() => this.#notice.set(text ?? (outcome.result === null ? undefined : RECHECK_RESULT_TEXT[outcome.result]) ?? 'Máy chủ đã xác nhận thao tác. Đây là trạng thái mới nhất.'));
    };
  }

  #reloaded(text: string): void {
    void this.load().then(() => this.#notice.set(text));
  }

  #reasonField(): { readonly input: HTMLInputElement; readonly element: HTMLElement; readonly error: HTMLElement } {
    const input = reasonInput();
    const field = labelled('Lý do', 'einvoice-reason', input, 'Ghi vào nhật ký, không nhập thông tin cá nhân của khách.');
    return { input, element: field.element, error: field.error };
  }

  #recheck(detail: EinvoiceDetail): void {
    const reason = this.#reasonField();
    this.#runner.open({
      title: 'Kiểm tra lại với SePay?',
      description: 'Hỏi SePay xem hóa đơn của lần nạp này đã có chưa. Không tạo hóa đơn mới; nếu có, hệ thống cập nhật số hóa đơn.',
      fields: [reason.element],
      confirmLabel: 'Kiểm tra lại',
      build: () => {
        const text = checkReason(reason.input.value);
        setMessage(reason.error, text === undefined ? `Nhập lý do (tối đa ${REASON_MAX} ký tự).` : undefined);
        if (text === undefined) {
          return undefined;
        }
        const key = this.host.newKey();
        return () => this.host.source.recheck({ key, topupId: detail.topupId, reason: text });
      },
      done: this.#finish(undefined),
      reload: (text) => this.#reloaded(text),
    });
  }

  #resend(detail: EinvoiceDetail): void {
    const reason = this.#reasonField();
    const consumer = h('input', { id: 'einvoice-consumer', type: 'checkbox' });
    const consumerField = h(
      'div',
      { class: 'field' },
      h('label', { for: 'einvoice-consumer', class: 'label' }, consumer, ' Xuất cho người tiêu dùng'),
      h('p', { class: 'hint' }, 'Nếu chọn: hóa đơn KHÔNG có tên, địa chỉ, mã số thuế của khách; khách không dùng được để khai thuế và không sửa lại được sau khi xuất. Chỉ chọn khi SePay từ chối thông tin người mua và khách đồng ý. Nếu bỏ chọn: giữ thông tin khách đã nhập.'),
    );
    this.#runner.open({
      title: 'Gửi lại hóa đơn?',
      description: 'Đưa hóa đơn về hàng chờ để hệ thống gửi sang SePay trong ít phút. Chỉ gửi lại khi SePay xác nhận chưa có hóa đơn, công tắc đang bật và vẫn trong ngày nạp.',
      fields: [consumerField, reason.element],
      confirmLabel: 'Gửi lại',
      build: () => {
        const text = checkReason(reason.input.value);
        setMessage(reason.error, text === undefined ? `Nhập lý do (tối đa ${REASON_MAX} ký tự).` : undefined);
        if (text === undefined) {
          return undefined;
        }
        const key = this.host.newKey();
        const asConsumer = consumer.checked;
        return () => this.host.source.resend({ key, topupId: detail.topupId, reason: text, asConsumer });
      },
      done: this.#finish('Đã đưa hóa đơn về hàng chờ. Hệ thống sẽ gửi sang SePay trong ít phút; tải lại để xem kết quả.'),
      reload: (text) => this.#reloaded(text),
    });
  }

  #record(detail: EinvoiceDetail): void {
    const form = recordForm(this.host, false, detail.kind);
    this.#runner.open({
      title: 'Ghi hóa đơn làm tay',
      description: 'Chỉ ghi lại hóa đơn bạn đã xuất tay trên cổng SePay; không tạo hóa đơn mới. Mỗi lần nạp chỉ ghi một hóa đơn và không sửa được sau khi ghi.',
      fields: form.fields,
      confirmLabel: 'Ghi hóa đơn',
      build: () => {
        const ready = form.read().ready;
        if (ready === undefined) {
          return undefined;
        }
        const key = this.host.newKey();
        return () => this.host.source.record({ ...ready, topupId: detail.topupId, kind: detail.kind, key });
      },
      done: this.#finish('Đã ghi hóa đơn làm tay.'),
      reload: (text) => this.#reloaded(text),
    });
  }
}
