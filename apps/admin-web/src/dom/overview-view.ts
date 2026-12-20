import { customRangeError, Metric, MetricLink, notReadyText, Overview, OVERVIEW_RANGE_LABEL, OVERVIEW_RANGES, OverviewRange, OverviewSource, SuccessRate, vietnamToday } from '../core/overview.js';
import { formatVnd } from '../core/deliveries.js';
import { h, primary, secondary, svg } from './dom.js';
import { icon, UiIconName } from './icons.js';
import { loadOpsMap } from './ops-map-panel.js';
import { failurePanel, notWiredPanel, skeleton } from './states.js';

export interface OverviewHost {
  readonly source: OverviewSource;
  readonly onSessionLost: () => void;
  readonly onForbidden: () => void;
  readonly login: () => void;
  readonly home: () => void;
  readonly open: (link: MetricLink) => void;
  readonly openQueue: () => void;
  readonly now?: () => number;
}

const VIETNAM = 'Asia/Ho_Chi_Minh';

export function formatVietnamTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: VIETNAM, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

export function formatDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match === null ? day : `${match[3]}/${match[2]}/${match[1]}`;
}

type Format = 'count' | 'vnd' | 'signed-vnd';

function formatValue(value: number, format: Format): string {
  switch (format) {
    case 'vnd':
      return formatVnd(value);
    case 'signed-vnd':
      return `${value > 0 ? '+' : value < 0 ? '−' : ''}${formatVnd(Math.abs(value))}`;
    default:
      return value.toLocaleString('vi-VN');
  }
}

interface CardSpec {
  readonly label: string;
  readonly symbol?: UiIconName;
  readonly metric: Metric | undefined;
  readonly format?: Format;
  readonly note?: string;
  readonly tone?: 'wait' | 'ok' | 'lock' | 'neutral';
}

const TODO_LABEL: Record<string, string> = {
  shipper_profiles_pending: 'Hồ sơ shipper chờ duyệt',
  shop_profiles_pending: 'Hồ sơ quán chờ duyệt',
  topups_pending: 'Yêu cầu nạp tiền chờ xử lý',
  withdrawals_pending: 'Yêu cầu hoàn chờ xử lý',
  deliveries_stopped: 'Delivery đã ngừng tìm shipper, chưa gọi lại',
  custody_open: 'Giao thất bại, hàng chưa xử lý xong',
  complaints_unhandled: 'Phản ánh chưa xử lý',
};
const TODO_ORDER = ['shipper_profiles_pending', 'shop_profiles_pending', 'topups_pending', 'withdrawals_pending', 'deliveries_stopped', 'custody_open', 'complaints_unhandled'];

export class OverviewView {
  readonly #body: HTMLElement;
  readonly #stamp = h('p', { class: 'ov-stamp', id: 'overview-stamp' });
  readonly #custom: HTMLElement;
  readonly #from: HTMLInputElement;
  readonly #to: HTMLInputElement;
  readonly #customError: HTMLElement;
  readonly #map = h('div', { class: 'ov-map' });
  readonly #buttons = new Map<OverviewRange, HTMLButtonElement>();
  #range: OverviewRange = 'today';
  #latest = 0;
  #disposed = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: OverviewHost,
  ) {
    this.#body = h('div', { class: 'ov-body', 'aria-live': 'polite' });
    this.#from = h('input', { id: 'overview-from', type: 'date', class: 'search-input', 'aria-label': 'Từ ngày' });
    this.#to = h('input', { id: 'overview-to', type: 'date', class: 'search-input', 'aria-label': 'Đến ngày' });
    this.#customError = h('p', { class: 'message message-error', role: 'alert', hidden: true });
    const apply = primary('Áp dụng', 'button');
    apply.classList.add('btn-inline');
    apply.addEventListener('click', () => this.#applyCustom());
    this.#custom = h('div', { class: 'toolbar toolbar-filters ov-custom', hidden: true }, this.#from, this.#to, apply);
    const group = h('div', { class: 'ov-ranges', role: 'group', 'aria-label': 'Khoảng thời gian' });
    for (const range of OVERVIEW_RANGES) {
      const button = h('button', { type: 'button', class: 'ov-range', 'aria-pressed': String(range === this.#range) }, OVERVIEW_RANGE_LABEL[range]);
      button.addEventListener('click', () => this.#select(range));
      this.#buttons.set(range, button);
      group.append(button);
    }
    const refresh = secondary('Làm mới');
    refresh.setAttribute('aria-label', 'Làm mới');
    refresh.prepend(icon('refresh', 18));
    refresh.classList.add('btn-inline');
    refresh.addEventListener('click', () => void this.load());
    root.replaceChildren(
      h(
        'section',
        { class: 'content content-wide', 'aria-labelledby': 'overview-title' },
        h(
          'header',
          { class: 'page-head' },
          h('div', {}, h('h1', { class: 'title', tabindex: '-1', id: 'overview-title' }, 'Điều hành'), this.#stamp),
          group,
          refresh,
        ),
        this.#custom,
        this.#customError,
        this.#body,
        this.#map,
      ),
    );
    void loadOpsMap(this.#map, { onSessionLost: () => this.host.onSessionLost() });
  }

  dispose(): void {
    this.#disposed = true;
  }

  #select(range: OverviewRange): void {
    this.#range = range;
    for (const [value, button] of this.#buttons) {
      button.setAttribute('aria-pressed', String(value === range));
    }
    this.#custom.hidden = range !== 'custom';
    this.#customError.hidden = true;
    if (range === 'custom') {
      const today = vietnamToday((this.host.now ?? Date.now)());
      if (this.#to.value === '') {
        this.#to.value = today;
      }
      if (this.#from.value === '') {
        this.#from.value = today;
      }
      this.#from.max = today;
      this.#to.max = today;
      return;
    }
    void this.load();
  }

  #applyCustom(): void {
    const error = customRangeError(this.#from.value, this.#to.value, (this.host.now ?? Date.now)());
    this.#customError.textContent = error ?? '';
    this.#customError.hidden = error === undefined;
    if (error === undefined) {
      void this.load();
    }
  }

  async load(): Promise<void> {
    const token = ++this.#latest;
    this.#stamp.textContent = '';
    this.#body.setAttribute('aria-busy', 'true');
    this.#body.replaceChildren(skeleton(4));
    const read = await this.host.source.read(this.#range === 'custom' ? { range: 'custom', from: this.#from.value, to: this.#to.value } : { range: this.#range });
    if (this.#disposed || token !== this.#latest) {
      return;
    }
    this.#body.removeAttribute('aria-busy');
    if (read.kind === 'not-wired') {
      this.#body.replaceChildren(notWiredPanel(read.reason));
      return;
    }
    if (read.kind === 'failed') {
      if (read.failure === 'session-expired') {
        this.host.onSessionLost();
      } else if (read.failure === 'forbidden') {
        this.host.onForbidden();
      }
      this.#body.replaceChildren(failurePanel(read.failure, { retry: () => void this.load(), login: this.host.login, home: this.host.home }, read.retryAfterSec));
      return;
    }
    this.#body.replaceChildren(...this.#render(read.overview));
  }

  #render(o: Overview): HTMLElement[] {
    const metric = (group: string, key: string): Metric | undefined => o.groups[group]?.metrics[key];
    const period = o.period.fromDay === o.period.toDay ? formatDay(o.period.fromDay) : `${formatDay(o.period.fromDay)} – ${formatDay(o.period.toDay)}`;
    this.#stamp.textContent = `Cập nhật lúc ${formatVietnamTime(o.generatedAt)} (giờ Việt Nam)`;
    const periodCards: CardSpec[] = [
      { label: 'Order phát sinh', symbol: 'receipt', note: 'Theo ngày phát sinh', metric: metric('orders', 'created') },
      { label: 'Delivery tạo mới', symbol: 'truck', metric: metric('deliveries_period', 'created'), note: 'Theo ngày tạo' },
      { label: 'Giao thành công', symbol: 'check', metric: metric('deliveries_period', 'completed'), note: 'Theo ngày kết thúc', tone: 'ok' },
      { label: 'Giao thất bại', symbol: 'x', metric: metric('deliveries_period', 'failed'), note: 'Theo ngày kết thúc', tone: 'lock' },
    ];
    const moneyCards: CardSpec[] = [
      { label: 'Phí nền tảng đã thu', metric: metric('money_period', 'commission_vnd'), format: 'vnd', note: 'Theo ngày ghi sổ cái' },
      { label: 'Điều chỉnh (ròng)', metric: metric('money_period', 'adjustment_net_vnd'), format: 'signed-vnd', note: 'Theo ngày ghi sổ cái' },
      { label: 'Nạp phí dịch vụ đã duyệt', metric: metric('money_period', 'topup_vnd'), format: 'vnd', note: 'Tiền nạp không phải doanh thu' },
    ];
    const activity: CardSpec[] = [
      { label: 'Order chờ xác nhận', metric: metric('orders', 'awaiting_confirmation') },
      { label: 'Đang tìm shipper', metric: metric('deliveries_now', 'searching'), tone: 'wait' },
      { label: 'Chờ lấy hàng', metric: metric('deliveries_now', 'waiting_pickup'), tone: 'wait' },
      { label: 'Đang giao', metric: metric('deliveries_now', 'delivering'), tone: 'ok' },
    ];
    const currentCards: CardSpec[] = [
      { label: 'Quán đang nhận đơn', metric: metric('partners_now', 'shops_online') },
      { label: 'Shipper bật nhận đơn', metric: metric('partners_now', 'shippers_accepting') },
      { label: 'Shipper đủ điều kiện nhận', metric: metric('partners_now', 'shippers_eligible'), note: 'Điều kiện chung; khoảng cách xét theo từng đơn' },
      { label: 'Nạp chờ xử lý', metric: metric('money_now', 'topup_pending'), tone: 'wait' },
      { label: 'Yêu cầu hoàn chờ xử lý', metric: metric('money_now', 'withdrawal_pending'), tone: 'wait' },
      { label: 'Tổng số dư phí dịch vụ', metric: metric('money_now', 'wallet_balance_vnd'), format: 'vnd' },
      { label: 'Đang giữ (hold)', metric: metric('money_now', 'wallet_held_vnd'), format: 'vnd' },
      { label: 'Khả dụng', metric: metric('money_now', 'wallet_available_vnd'), format: 'vnd' },
    ];
    const max = Math.max(1, ...activity.map(({ metric }) => metric?.status === 'OK' ? metric.value : 0));
    const rows = activity.map((spec) => {
      const card = this.#card(spec);
      if (spec.metric?.status === 'OK') {
        card.insertBefore(h('progress', { max: String(max), value: String(spec.metric.value), 'aria-hidden': 'true' }), card.querySelector('.ov-value'));
      }
      return card;
    });
    return [
      h('section', { class: 'ov-period', 'aria-labelledby': 'ov-period-title' },
        h('div', { class: 'ov-heading' }, h('h2', { class: 'subtitle', id: 'ov-period-title' }, 'Phát sinh trong kỳ'), h('span', { class: 'hint' }, `Kỳ: ${period}`)),
        h('div', { class: 'ov-summary' }, ...periodCards.map((card) => this.#card(card))),
      ),
      h('div', { class: 'ov-dashboard' },
        this.#rateCard(o.successRate, metric('deliveries_period', 'completed')),
        this.#todo(o),
        h('section', { class: 'ov-activity' },
          h('div', { class: 'ov-heading' }, h('h2', { class: 'subtitle' }, 'Đơn và giao hàng'), h('span', { class: 'ov-now' }, 'Hiện tại')),
          ...rows,
        ),
      ),
      h('section', { class: 'ov-financial' },
        h('div', { class: 'ov-heading' }, h('h2', { class: 'subtitle' }, 'Tài chính'), h('span', { class: 'hint' }, `Kỳ: ${period}`)),
        ...moneyCards.map((card) => this.#card(card)),
      ),
      h('section', { 'aria-labelledby': 'ov-now-title' },
        h('h2', { class: 'subtitle', id: 'ov-now-title' }, 'Trạng thái hiện tại'),
        h('p', { class: 'ov-scope' }, 'Tình hình tại thời điểm cập nhật, không phụ thuộc kỳ đã chọn.'),
        h('div', { class: 'ov-grid' }, ...currentCards.map((card) => this.#card(card))),
      ),
    ];
  }

  #card(spec: CardSpec): HTMLElement {
    const metric = spec.metric;
    const link = metric?.status === 'OK' ? metric.link : undefined;
    let value: string;
    let reason: string | undefined;
    switch (metric?.status) {
      case 'OK':
        value = formatValue(metric.value, spec.format ?? 'count');
        break;
      case 'FORBIDDEN':
        value = '—';
        reason = 'Bạn không có quyền xem số này';
        break;
      case 'NOT_READY':
        value = '—';
        reason = notReadyText(metric.reason);
        break;
      default:
        value = '—';
        reason = 'Không tải được số này';
    }
    const tone = metric?.status === 'OK' ? spec.tone ?? 'neutral' : 'muted';
    const children = [
      h('span', { class: 'ov-label' }, spec.symbol ? icon(spec.symbol, 20) : undefined, spec.label),
      h('span', { class: 'ov-value', ...(metric?.status === 'OK' ? {} : { 'aria-label': `${spec.label}: không có số liệu` }) }, value),
      reason === undefined ? (spec.note === undefined ? undefined : h('span', { class: 'ov-note' }, spec.note)) : h('span', { class: 'ov-reason' }, reason),
    ];
    if (link === undefined) {
      return h('div', { class: `ov-card ov-${tone}` }, ...children);
    }
    const button = h('button', { type: 'button', class: `ov-card ov-link ov-${tone}`, 'aria-label': `${spec.label}: ${value}. Mở danh sách` }, ...children);
    button.addEventListener('click', () => this.host.open(link));
    return button;
  }

  #rateCard(rate: SuccessRate, completed: Metric | undefined): HTMLElement {
    if ('status' in rate) {
      return this.#card({ label: 'Tỷ lệ giao thành công', metric: rate.status === 'NOT_READY' ? { status: 'NOT_READY', reason: '' } : { status: rate.status } });
    }
    const percent = rate.denominator === 0 ? '—' : `${(Math.round((rate.numerator / rate.denominator) * 1000) / 10).toLocaleString('vi-VN')}%`;
    const link = completed?.status === 'OK' ? completed.link : undefined;
    const ring = rate.denominator === 0 ? undefined : svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
      svg('circle', { cx: '50', cy: '50', r: '44', fill: 'none', stroke: 'var(--error)', 'stroke-width': '10' }),
      svg('circle', { cx: '50', cy: '50', r: '44', fill: 'none', stroke: 'var(--ok)', 'stroke-width': '10', pathLength: '100', 'stroke-dasharray': `${100 * rate.numerator / rate.denominator} 100`, transform: 'rotate(-90 50 50)' }),
    );
    const children = [
      h('span', { class: 'ov-label' }, 'Tỷ lệ giao thành công'),
      h('span', { class: 'ov-value' }, ring, percent),
      h('span', { class: 'ov-note' }, rate.denominator === 0 ? 'Chưa có delivery kết thúc trong kỳ' : `${rate.denominator.toLocaleString('vi-VN')} lượt giao đã kết thúc trong kỳ`),
      rate.denominator === 0 ? undefined : h('span', { class: 'ov-legend' },
        h('span', {}, 'Thành công ', h('strong', {}, rate.numerator.toLocaleString('vi-VN'))),
        h('span', {}, 'Thất bại ', h('strong', {}, (rate.denominator - rate.numerator).toLocaleString('vi-VN'))),
      ),
    ];
    if (link === undefined) {
      return h('div', { class: 'ov-card ov-rate' }, ...children);
    }
    const button = h('button', { type: 'button', class: 'ov-card ov-link ov-rate', 'aria-label': `Tỷ lệ giao thành công: ${percent}. Mở danh sách giao thành công` }, ...children);
    button.addEventListener('click', () => this.host.open(link));
    return button;
  }

  #todo(o: Overview): HTMLElement {
    const byKey = new Map(o.todo.map((item) => [item.key, item.metric]));
    const symbols: UiIconName[] = ['rider', 'store', 'plus-circle', 'minus-circle', 'truck', 'alert', 'chat'];
    const rows = TODO_ORDER.map((key, index) => {
      const metric = byKey.get(key);
      const label = TODO_LABEL[key] ?? key;
      let status: HTMLElement;
      let action: HTMLElement | undefined;
      switch (metric?.status) {
        case 'OK': {
          status = h('span', { class: `ov-todo-count${metric.value > 0 ? ' ov-todo-open' : ''}` }, metric.value.toLocaleString('vi-VN'));
          const link = metric.link;
          if (link !== undefined) {
            const open = secondary('Mở danh sách');
            open.classList.add('btn-inline', 'ov-open');
            open.replaceChildren(icon('chevron-down', 16));
            open.setAttribute('aria-label', `${label}: ${String(metric.value)}. Mở danh sách`);
            open.addEventListener('click', () => this.host.open(link));
            action = open;
          }
          break;
        }
        case 'FORBIDDEN':
          status = h('span', { class: 'ov-reason' }, 'Bạn không có quyền xem mục này');
          break;
        case 'NOT_READY':
          status = h('span', { class: 'ov-reason' }, notReadyText(metric.reason));
          break;
        default:
          status = h('span', { class: 'ov-reason' }, 'Không tải được mục này');
      }
      return h('li', { class: 'ov-todo-row' }, icon(symbols[index] ?? 'file', 18), h('span', { class: 'ov-todo-label' }, label), status, action);
    });
    const files = secondary('Xem danh sách hồ sơ đang chờ');
    files.classList.add('btn-inline');
    files.addEventListener('click', () => this.host.openQueue());
    return h('section', { class: 'ov-tasks', 'aria-labelledby': 'ov-todo-title' }, h('div', { class: 'ov-heading' }, h('h2', { class: 'subtitle', id: 'ov-todo-title' }, 'Việc cần xử lý'), h('span', { class: 'ov-now' }, 'Hiện tại')), h('ul', { class: 'ov-todo' }, ...rows), h('p', {}, files));
  }
}
