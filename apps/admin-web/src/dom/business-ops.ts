import { BusinessApi, BusinessApiError, businessError } from '../core/business-api.js';
import { h } from './dom.js';

// "Vận hành" tab of the Mini Business (issues #241 / #242): the four operations questions and the anomaly SIGNALS. It draws what the server sent for this actor: a block the
// actor may not read arrives as FORBIDDEN and says so; a figure without a denominator is "Chưa đủ dữ liệu" (never 0 %); a flag is for a person to review, with its evidence.
// Everything is created with createElement/textContent; no figure is computed here. Presentation only: labels are display mappings, no business rule lives here.

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAYS = ['', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy', 'Chủ nhật'];
const RULE_LABEL: Record<string, string> = {
  CUSTOMER_ORDER_CANCELS: 'Khách đặt món rồi hủy nhiều',
  DIRECT_CALL_CANCELS: 'Gọi ship rồi hủy nhiều',
  SHIPPER_ABANDONS: 'Shipper nhận rồi bỏ nhiều',
  REPEAT_PAIR_CANCELS: 'Cùng khách–quán–shipper hủy lặp trong ngày',
};
const STATUS_LABEL: Record<string, string> = { NEW: 'Mới', REVIEWING: 'Đang xem xét', CHECKED: 'Đã kiểm tra', DISMISSED: 'Bỏ qua' };
const STATUS_TONE: Record<string, string> = { NEW: 'biz-st-pending', REVIEWING: 'biz-st-pending', CHECKED: 'biz-st-ok', DISMISSED: 'biz-st-off' };
const STEP_LABEL: Record<string, string> = { AWAITING_SHOP: 'Chờ quán xác nhận', CONFIRMED: 'Đã xác nhận, chưa gọi ship', SEARCHING: 'Đang tìm shipper', ASSIGNED: 'Shipper đã nhận, chưa lấy hàng', PICKED_UP: 'Đã lấy hàng / đang giao' };
const ACTION_LABEL: Record<string, string> = { review: 'Bắt đầu xem xét', check: 'Đánh dấu đã kiểm tra', dismiss: 'Bỏ qua (cảnh báo sai)', reopen: 'Mở lại', note: 'Thêm ghi chú' };
const ACTOR_LABEL: Record<string, string> = { CUSTOMER: 'Khách', SHOP: 'Quán', SHIPPER: 'Shipper', SYSTEM: 'Hệ thống', ADMIN: 'Quản trị', CREATOR: 'Người tạo yêu cầu', UNKNOWN: 'Chưa rõ' };

const MISSING = 'Chưa đủ dữ liệu';
const MISSING_NOTE = 'nghĩa là chưa đủ dữ liệu, không phải 0%.';
const secs = (value: number | null | undefined): string => (value === null || value === undefined ? '—' : value < 90 ? `${String(value)} giây` : `${String(Math.round(value / 60))} phút`);
const time = (iso: string): string => new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
const isMissing = (rate: Json | undefined): boolean => rate === undefined || rate.pct === null;
/** A missing figure is a small muted dash that says what it is; the explanation is written once per card, not on every line. */
const dash = (): HTMLElement => h('span', { class: 'biz-dash', title: MISSING, 'aria-label': MISSING }, '—');
const rate = (r: Json | undefined): HTMLElement => (isMissing(r) ? dash() : h('span', { class: 'biz-rate' }, `${String(r!.pct).replace('.', ',')}%`, h('small', { class: 'biz-denom' }, ` (${String(r!.numerator)}/${String(r!.denominator)})`)));
const stat = (label: string, value: Node | string): HTMLElement => h('div', { class: 'biz-stat' }, h('span', { class: 'biz-stat-label' }, label), h('span', { class: 'biz-stat-value' }, value));
const info = (text: string): HTMLElement => h('p', { class: 'biz-info' }, h('span', { class: 'biz-info-icon', 'aria-hidden': 'true' }, 'ⓘ '), text);
const flag = (text: string): HTMLElement => h('span', { class: 'biz-flag-warn' }, text);
const missingNote = (): HTMLElement => h('p', { class: 'biz-info biz-missing-note' }, h('span', { class: 'biz-dash', 'aria-hidden': 'true' }, '—'), ' ' + MISSING_NOTE);
const btn = (label: string, run: () => void, kind = ''): HTMLButtonElement => {
  const b = h('button', { type: 'button', class: 'business-button ' + kind }, label);
  b.onclick = run;
  return b;
};
/** Numbered card: the order number sits in a round badge, the title carries no number. */
const card = (title: string, opts: { badge?: string; block?: string } = {}, ...kids: (Node | string | undefined)[]): HTMLElement =>
  h('section', { class: 'business-panel biz-card', 'data-block': opts.block }, h('div', { class: 'biz-card-head' }, opts.badge === undefined ? undefined : h('span', { class: 'biz-num-badge', 'aria-hidden': 'true' }, opts.badge), h('h3', {}, title)), ...kids);
/** Compact numeric table: first column label (left), the rest right-aligned figures. */
const grid = (head: string[], rows: (Node | string | undefined)[][]): HTMLElement =>
  h('div', { class: 'business-table biz-table-wrap' }, h('table', { class: 'biz-grid-table' },
    h('thead', {}, h('tr', {}, ...head.map((c, i) => h('th', { scope: 'col', class: i > 0 ? 'biz-num' : '' }, c)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c, i) => h('td', { class: i > 0 ? 'biz-num' : '' }, c)))))));

export interface OpsHost {
  readonly api: BusinessApi;
  readonly content: HTMLElement;
  readonly current: () => boolean;
  readonly fail: (error: unknown) => void;
  readonly isSystem: () => boolean;
}

export class BusinessOps {
  #range = 'today';
  #source = 'ALL';
  #status = 'OPEN';
  #drill: Json | undefined;

  constructor(private readonly host: OpsHost) {}

  async load(): Promise<void> {
    const { api, content } = this.host;
    const query = `range=${this.#range}&source=${this.#source}`;
    const [overview, anomalies] = await Promise.all([
      api.call<Json>('/v1/admin/ops-analytics?' + query),
      api.call<Json>('/v1/admin/ops-anomalies?status=' + this.#status).catch((error: unknown) => (error instanceof BusinessApiError && error.status === 403 ? undefined : Promise.reject(error))),
    ]);
    if (!this.host.current()) return;
    const root = h('div', { class: 'business-ops biz-ops' }, this.#filters(), this.#search(overview), this.#confirm(overview), this.#supply(overview), this.#cancel(overview));
    root.append(anomalies === undefined ? card('Cần xem xét / bất thường', {}, h('p', { class: 'business-muted' }, 'Tài khoản này chưa được cấp quyền xem mục này.')) : this.#anomalies(anomalies));
    content.replaceChildren(root);
  }

  #filters(): HTMLElement {
    const range = h('select', { 'aria-label': 'Khoảng thời gian' }, h('option', { value: 'today' }, 'Hôm nay'), h('option', { value: '7d' }, '7 ngày'), h('option', { value: '30d' }, '30 ngày')) as HTMLSelectElement;
    const source = h('select', { 'aria-label': 'Loại yêu cầu' }, h('option', { value: 'ALL' }, 'Tất cả'), h('option', { value: 'ORDER' }, 'Đặt món'), h('option', { value: 'DIRECT' }, 'Gọi ship')) as HTMLSelectElement;
    range.value = this.#range;
    source.value = this.#source;
    const apply = (): void => {
      this.#range = range.value;
      this.#source = source.value;
      this.#drill = undefined;
      void this.load().catch((error) => this.host.fail(error));
    };
    range.onchange = apply;
    source.onchange = apply;
    return h('section', { class: 'business-panel biz-ops-filters' },
      h('div', { class: 'biz-card-head' }, h('h2', {}, 'Phân tích vận hành')),
      h('div', { class: 'biz-filter-grid' },
        h('label', { class: 'biz-field' }, h('span', { class: 'biz-field-label' }, 'Khoảng thời gian'), range),
        h('label', { class: 'biz-field' }, h('span', { class: 'biz-field-label' }, 'Loại'), source)),
      h('details', { class: 'biz-note-fold' }, h('summary', {}, 'Ghi chú về giờ và số liệu'), info('Giờ Việt Nam. Số liệu của hôm nay chưa kết thúc: yêu cầu/đơn đang chạy được tính riêng, không tính là thất bại hay hủy.')));
  }

  #blocked(title: string, badge: string, block: Json): HTMLElement | undefined {
    if (block.status === 'FORBIDDEN') return card(title, { badge }, h('p', { class: 'business-muted' }, 'Bạn chưa được cấp quyền xem ứng dụng Quán và Shipper cần cho mục này.'));
    if (block.status === 'NOT_APPLICABLE') return card(title, { badge }, h('p', { class: 'business-muted' }, String(block.note)));
    return undefined;
  }

  #search(o: Json): HTMLElement {
    const b = o.search_failures as Json;
    const blocked = this.#blocked('Không tìm được shipper', '1', b);
    if (blocked) return blocked;
    const kids: (Node | string | undefined)[] = [
      h('div', { class: 'biz-stats' },
        stat('Yêu cầu tìm shipper', String(b.requests)),
        stat('Đang tìm', String(b.still_searching)),
        stat('Đã có shipper nhận', String(b.matched)),
        stat('Hết thời gian, không ai nhận', rate(b.failed)),
        stat('Đã nhận rồi bỏ, hết giờ', String(b.failed_after_release)),
        stat('Khách/quán tự hủy khi chưa ai nhận', String(b.cancelled_by_creator)),
        stat('Lượt shipper bỏ', String(b.shipper_releases)),
        stat('Ghép trung vị / p90', `${secs(b.match_seconds.median)} / ${secs(b.match_seconds.p90)}`)),
      info(String(b.causes_note)),
    ];
    if (b.low_sample) kids.push(flag('Mẫu thấp: chưa nên kết luận'));
    if (isMissing(b.failed)) kids.push(missingNote());
    kids.push(btn('Xem các yêu cầu không tìm được shipper', () => void this.#showDrill('search_failed', null, 'Yêu cầu không tìm được shipper'), 'biz-btn-secondary'));
    return card('Không tìm được shipper', { badge: '1', block: 'search' }, ...kids);
  }

  #confirm(o: Json): HTMLElement {
    const b = o.shop_confirmation as Json;
    const blocked = this.#blocked('Quán xác nhận chậm', '2', b);
    if (blocked) return blocked;
    const kids: (Node | string | undefined)[] = [
      h('div', { class: 'biz-stats' },
        stat('Đơn cần quán xác nhận', String(b.orders)),
        stat('Đang chờ', String(b.waiting)),
        stat('Đã xác nhận', String(b.confirmed)),
        stat('Quán từ chối', String(b.rejected)),
        stat('Xác nhận chậm', rate(b.slow)),
        stat('Hết hạn, không ai xác nhận', rate(b.expired)),
        stat('Thời gian xác nhận (trung vị / p90)', `${secs(b.confirm_seconds.median)} / ${secs(b.confirm_seconds.p90)}`)),
      info(String(b.slow_rule)),
    ];
    if (b.low_sample) kids.push(flag('Mẫu thấp: chưa nên xếp hạng quán'));
    const shops = b.shops as Json[];
    if (shops.length) kids.push(grid(['Quán', 'Đơn', 'Chậm', 'Hết hạn', 'Trung vị', 'p90'], shops.map((s) => [
      h('span', {}, String(s.name), s.low_sample ? flag('Mẫu thấp') : undefined), String(s.samples), String(s.slow), String(s.expired), secs(s.median_seconds), secs(s.p90_seconds),
    ])));
    if (isMissing(b.slow) || isMissing(b.expired)) kids.push(missingNote());
    kids.push(h('div', { class: 'biz-btn-row' }, btn('Xem đơn xác nhận chậm', () => void this.#showDrill('slow_confirm', null, 'Đơn quán xác nhận chậm'), 'biz-btn-secondary'), btn('Xem đơn hết hạn', () => void this.#showDrill('expired_confirm', null, 'Đơn hết hạn chờ quán'), 'biz-btn-secondary')));
    return card('Quán xác nhận chậm', { badge: '2', block: 'confirm' }, ...kids);
  }

  #supply(o: Json): HTMLElement {
    const b = o.supply_demand as Json;
    const blocked = this.#blocked('Giờ nghi thiếu shipper', '3', b);
    if (blocked) return blocked;
    const cells = [...(b.cells as Json[])].filter((c) => c.requests > 0).sort((x, y) => (y.not_matched_pct ?? -1) - (x.not_matched_pct ?? -1) || y.requests - x.requests).slice(0, 12);
    const kids: (Node | string | undefined)[] = [info(String(b.note))];
    if (cells.length === 0) kids.push(h('p', { class: 'biz-empty' }, 'Chưa có yêu cầu trong kỳ.'));
    else {
      kids.push(grid(['Khung giờ', 'Yêu cầu', 'Không ghép', 'Ghép TV', 'Cung'], cells.map((c) => [
        h('span', {}, `${DAYS[c.weekday] ?? ''} ${String(c.hour)}h`, c.low_sample ? flag('Mẫu thấp') : undefined),
        String(c.requests),
        c.not_matched_pct === null ? dash() : `${String(c.not_matched_pct).replace('.', ',')}%`,
        secs(c.median_match_seconds),
        c.supply_avg_online === null ? h('span', { class: 'biz-muted-text' }, 'chưa ghi nhận cung') : `Online TB ${String(c.supply_avg_online)} · sẵn sàng TB ${String(c.supply_avg_ready)}`,
      ])));
      if (cells.some((c) => c.not_matched_pct === null)) kids.push(missingNote());
    }
    return card('Giờ nghi thiếu shipper', { badge: '3', block: 'supply' }, ...kids);
  }

  #cancel(o: Json): HTMLElement {
    const b = o.cancellations as Json;
    const blocked = this.#blocked('Đơn bị hủy nhiều nhất ở bước nào', '4', b);
    if (blocked) return blocked;
    const kids: (Node | string | undefined)[] = [];
    let missing = false;
    const cohort = (title: string, view: Json | null, drill: boolean): void => {
      if (view === null) return;
      kids.push(h('h4', { class: 'biz-sub' }, title));
      const rows = (view.steps as Json[]).map((s) => {
        missing = missing || isMissing(s.cancelled);
        const actors = Object.entries(s.by_actor as Record<string, number>).map(([actor, n]) => `${ACTOR_LABEL[actor] ?? actor}: ${String(n)}`).join(', ');
        const label = h('span', {}, STEP_LABEL[s.step] ?? String(s.step), actors === '' ? undefined : h('small', { class: 'biz-muted-text biz-block' }, actors),
          drill && s.cancelled.numerator > 0 ? btn('Xem đơn hủy ở bước này', () => void this.#showDrill('cancelled_at_step', String(s.step), `Đơn hủy ở bước: ${STEP_LABEL[s.step] ?? String(s.step)}`), 'biz-btn-inline') : undefined);
        return [label, String(s.entered), rate(s.cancelled)];
      });
      kids.push(grid(['Bước', 'Vào bước', 'Hủy'], rows));
      kids.push(h('p', { class: 'biz-muted-text biz-foot' }, `Hoàn tất: ${String(view.completed)} · đang chạy (chưa tính hủy): ${String(view.in_progress)}`));
    };
    cohort('Đặt món', b.order as Json | null, true);
    cohort('Gọi ship trực tiếp', b.direct as Json | null, false);
    kids.push(info(String(b.direct_note)));
    if (missing) kids.push(missingNote());
    return card('Đơn bị hủy nhiều nhất ở bước nào', { badge: '4', block: 'cancel' }, ...kids);
  }

  async #showDrill(kind: string, step: string | null, title: string, offset = 0): Promise<void> {
    try {
      const query = `range=${this.#range}&source=${this.#source}&kind=${kind}${step === null ? '' : '&step=' + step}&limit=20&offset=${String(offset)}`;
      const page = await this.host.api.call<Json>('/v1/admin/ops-analytics/drilldown?' + query);
      if (!this.host.current()) return;
      const kids: (Node | string | undefined)[] = [btn('← Bảng phân tích', () => void this.load().catch((error) => this.host.fail(error)), 'biz-btn-inline')];
      for (const item of page.items as Json[]) kids.push(h('p', { class: 'biz-line' }, `${String(item.code)} · ${String(item.shop_name ?? '—')} · ${String(item.state)} · ${time(String(item.at))}${item.detail ? ' · ' + String(item.detail) : ''}`));
      if (offset + 20 < page.total) kids.push(btn('Xem tiếp', () => void this.#showDrill(kind, step, title, offset + 20), 'biz-btn-secondary'));
      this.host.content.replaceChildren(card(`${title} · ${String(page.total)}`, { block: 'drill' }, ...kids));
    } catch (error) {
      this.host.fail(error);
    }
  }

  // ---- anomalies ----------------------------------------------------------------------------------------------------------------

  #anomalies(a: Json): HTMLElement {
    const kids: (Node | string | undefined)[] = [info(String(a.note))];
    const filter = h('select', { 'aria-label': 'Trạng thái' }, h('option', { value: 'OPEN' }, 'Đang mở'), h('option', { value: 'ALL' }, 'Tất cả'), ...Object.entries(STATUS_LABEL).map(([value, label]) => h('option', { value }, label))) as HTMLSelectElement;
    filter.value = this.#status;
    filter.onchange = () => {
      this.#status = filter.value;
      void this.load().catch((error) => this.host.fail(error));
    };
    kids.push(h('label', { class: 'biz-field' }, h('span', { class: 'biz-field-label' }, 'Trạng thái'), filter));
    const items = a.items as Json[];
    if (items.length === 0) kids.push(h('p', { class: 'biz-empty' }, 'Không có tín hiệu nào cần xem xét.'));
    for (const c of items) {
      const occurrences = Number(c.occurrences);
      const sample = Number(c.sample);
      const ratio = sample > 0 ? Math.min(100, Math.round((occurrences / sample) * 100)) : 0;
      const fill = h('span', { class: 'biz-bar-fill' });
      fill.style.width = `${String(ratio)}%`;
      const rateText = c.rate_pct === null ? '' : ` · ${String(c.rate_pct).replace('.', ',')}%`;
      kids.push(h('button', { type: 'button', class: 'business-button biz-case', onclick: undefined },
        h('span', { class: 'biz-req-top' }, h('span', { class: 'biz-req-label' }, RULE_LABEL[c.rule] ?? String(c.rule)), h('span', { class: 'biz-state ' + (STATUS_TONE[c.status] ?? 'biz-st-off') }, STATUS_LABEL[c.status] ?? String(c.status))),
        h('span', { class: 'biz-progress' }, h('span', { class: 'biz-bar', 'aria-hidden': 'true' }, fill), h('span', { class: 'biz-progress-text' }, `${String(occurrences)}/${String(sample)}${rateText}`)),
        h('small', { class: 'biz-time' }, `cập nhật ${time(String(c.updated_at))}`)));
      (kids[kids.length - 1] as HTMLButtonElement).onclick = () => void this.#showCase(String(c.case_id));
    }
    if (this.host.isSystem()) kids.push(this.#settingsForm(a.settings as Json));
    return card('Cần xem xét / bất thường', { block: 'anomalies' }, ...kids);
  }

  async #showCase(id: string): Promise<void> {
    try {
      const c = await this.host.api.call<Json>('/v1/admin/ops-anomalies/' + id);
      if (!this.host.current()) return;
      const kids: (Node | string | undefined)[] = [
        btn('← Bảng phân tích', () => void this.load().catch((error) => this.host.fail(error)), 'biz-btn-inline'),
        h('p', { class: 'biz-line' }, `Trạng thái: ${STATUS_LABEL[c.status] ?? String(c.status)} · ${String(c.occurrences)}/${String(c.sample)} lượt${c.rate_pct === null ? '' : ` (${String(c.rate_pct).replace('.', ',')}%)`}`),
        h('p', { class: 'biz-muted-text' }, `Cửa sổ: ${time(String(c.window_from))} – ${time(String(c.window_to))} · mã đối tượng ${String(c.subject_id).slice(0, 8)}`),
        info('Đây là tín hiệu để xem xét, không phải kết luận gian lận; có thể do thời tiết, lỗi hệ thống hoặc không ghép được shipper.'),
      ];
      for (const e of c.evidence as Json[]) {
        kids.push(h('p', { class: 'biz-line' }, e.items !== undefined ? `${String(e.day)} · ${String(e.orders)} đơn hủy` : `${String(e.code)} · ${time(String(e.at))} · ${e.stage === 'BEFORE_SHOP_CONFIRM' ? 'trước khi quán xác nhận' : e.stage === 'AFTER_SHOP_CONFIRM' ? 'sau khi quán xác nhận' : e.stage === 'BEFORE_SHIPPER_ACCEPTED' ? 'trước khi shipper nhận' : e.stage === 'AFTER_SHIPPER_ACCEPTED' ? 'sau khi shipper nhận' : 'trước lấy hàng'} · lý do: ${e.reason === 'UNKNOWN' ? 'chưa rõ' : String(e.reason)}`));
      }
      for (const entry of c.history as Json[]) kids.push(h('p', { class: 'biz-muted-text' }, `${time(String(entry.at))} · ${ACTION_LABEL[entry.action] ?? String(entry.action)} → ${STATUS_LABEL[entry.to] ?? String(entry.to)}${entry.note ? ' · ' + String(entry.note) : ''}`));
      const can = c.can as string[];
      if (can.length === 0) kids.push(h('p', { class: 'business-muted' }, 'Chỉ xem: tài khoản này không có quyền xử lý ghi chú hoặc đóng tín hiệu này.'));
      else {
        const note = h('textarea', { rows: '3', maxlength: '500', 'aria-label': 'Ghi chú / lý do', placeholder: 'Ghi chú (bắt buộc khi kiểm tra, bỏ qua hoặc thêm ghi chú)' }) as HTMLTextAreaElement;
        kids.push(note);
        const actions = h('div', { class: 'biz-btn-row' });
        for (const action of can) {
          actions.append(btn(ACTION_LABEL[action] ?? action, () => {
            const text = note.value.normalize('NFC').replace(/\s+/gu, ' ').trim();
            if ((action === 'check' || action === 'dismiss' || action === 'note') && text === '') {
              this.host.fail(new BusinessApiError('ADMIN_INPUT_INVALID', 400));
              return;
            }
            void this.host.api.call(`/v1/admin/ops-anomalies/${id}/action`, { action, expected_version: c.version, ...(text === '' ? {} : { note: text }) }).then(() => this.#showCase(id)).catch((error) => this.host.fail(error));
          }, action === 'dismiss' ? 'business-danger' : ''));
        }
        kids.push(actions);
      }
      this.host.content.replaceChildren(card(RULE_LABEL[c.rule] ?? String(c.rule), { block: 'case' }, ...kids));
    } catch (error) {
      this.host.fail(error);
    }
  }

  #settingsForm(s: Json): HTMLElement {
    const field = (label: string, value: number): HTMLInputElement => h('input', { type: 'number', 'aria-label': label, value: String(value) }) as HTMLInputElement;
    const days = field('Cửa sổ (ngày)', s.window_days);
    const samples = field('Số mẫu tối thiểu', s.min_samples);
    const rate = field('Ngưỡng tỷ lệ (%)', s.rate_pct);
    const repeat = field('Lặp tối thiểu mỗi ngày', s.repeat_per_day);
    const reason = h('input', { type: 'text', 'aria-label': 'Lý do thay đổi', maxlength: '300', placeholder: 'Lý do thay đổi' }) as HTMLInputElement;
    const save = btn('Lưu ngưỡng', () => {
      void this.host.api.call('/v1/admin/ops-anomalies/settings', { window_days: Number(days.value), min_samples: Number(samples.value), rate_pct: Number(rate.value), repeat_per_day: Number(repeat.value), expected_version: s.version, reason: reason.value.trim() }).then(() => this.load()).catch((error) => this.host.fail(error));
    }, 'business-primary');
    return h('details', { class: 'biz-fold' }, h('summary', {}, 'Ngưỡng phát hiện (SYSTEM)'), h('label', {}, 'Cửa sổ (ngày) ', days), h('label', {}, 'Số mẫu tối thiểu ', samples), h('label', {}, 'Ngưỡng tỷ lệ (%) ', rate), h('label', {}, 'Lặp tối thiểu mỗi ngày ', repeat), reason, save);
  }
}

export { businessError };
