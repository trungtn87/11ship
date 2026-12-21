import { encodeQr, qrPath } from '../core/qr.js';

export type Attrs = Record<string, string | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | undefined)[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) {
      continue;
    }
    element.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children) {
    if (child !== undefined) {
      element.append(child);
    }
  }
  const [only] = children;
  if ((tag === 'td' || tag === 'th') && children.length === 1 && typeof only === 'string' && attrs.title === undefined) {
    element.setAttribute('title', only);
  }
  return element;
}

export const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg(tag: string, attrs: Record<string, string>, ...children: SVGElement[]): SVGElement {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}

export function eyeIcon(open: boolean): SVGElement {
  const paths = [
    svg('path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z' }),
    svg('circle', { cx: '12', cy: '12', r: '3' }),
  ];
  if (!open) {
    paths.push(svg('path', { d: 'M3 3l18 18' }));
  }
  return svg(
    'svg',
    { viewBox: '0 0 24 24', width: '24', height: '24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
    ...paths,
  );
}

export function brand(title = '11 Admin', caption = 'Quản trị'): HTMLElement {
  return h(
    'div',
    { class: 'brand' },
    h('span', { class: 'brand-tile' }, h('img', { class: 'brand-logo', src: '/logo-11-ui.png', alt: '11' })),
    h('span', { class: 'brand-text' }, h('span', { class: 'brand-title' }, title), h('span', { class: 'brand-name' }, caption)),
  );
}

export function authPage(card: HTMLElement): HTMLElement {
  const aside = h(
    'aside',
    { class: 'auth-aside', 'aria-label': 'Khu vực quản trị' },
    h('div', { class: 'auth-brand' }, h('span', { class: 'auth-tile' }, h('img', { class: 'auth-logo', src: '/logo-11-ui.png', alt: '' })), '11 Admin'),
    h(
      'div',
      { class: 'auth-intro' },
      h('p', { class: 'auth-title' }, 'Quản trị ', h('span', {}, 'hệ sinh thái ', h('strong', {}, '11'))),
      h('p', { class: 'auth-text' }, 'Khu vực dành riêng cho quản trị viên. Không dành cho khách hàng, chủ quán hay shipper.'),
    ),
    h('p', { class: 'auth-slogan' }, '11 — Cần là có'),
  );
  return h('div', { class: 'page page-auth' }, aside, h('main', { class: 'main' }, card));
}

export function message(kind: 'error' | 'notice' | 'warning', id: string): HTMLElement {
  return h('p', { id, class: `message message-${kind}`, role: kind === 'error' ? 'alert' : 'status', hidden: true });
}

export function setMessage(element: HTMLElement, text: string | undefined): void {
  const value = text ?? '';
  if (element.textContent !== value) {
    element.textContent = value;
  }
  element.hidden = value === '';
}

export function numberControl(input: HTMLInputElement, unit: string): HTMLElement {
  return h('div', { class: 'input-wrap number-control' }, input, h('label', { class: 'number-unit', for: input.id }, unit));
}

export function labelledNumber(input: HTMLInputElement, caption: string): HTMLElement {
  const parts = /^(.*) \(([^()]+)\)$/.exec(caption);
  return h('div', { class: 'field' },
    h('label', { for: input.id, class: 'label' }, parts?.[1] ?? caption),
    parts ? numberControl(input, parts[2]) : input,
  );
}

export function formActions(auxiliary: HTMLButtonElement[], changes: HTMLButtonElement[], sticky = false): HTMLElement {
  return h('div', { class: sticky ? 'sticky-save-bar' : 'form-actions' },
    h('div', { class: 'action-group' }, ...auxiliary),
    h('div', { class: 'action-group' }, ...changes),
  );
}

export function field(label: string, id: string, input: HTMLInputElement, extra?: HTMLElement, after?: HTMLElement): HTMLElement {
  const wrap = h('div', { class: 'input-wrap' }, input, extra);
  return h('div', { class: 'field' }, h('label', { for: id, class: 'label' }, label), wrap, after);
}

export function primary(label: string, type: 'submit' | 'button' = 'submit'): HTMLButtonElement {
  return h('button', { type, class: 'btn btn-primary' }, label);
}

const drawerTriggers = new WeakMap<HTMLElement, HTMLElement>();

export function renderDrawer(drawer: HTMLElement, ...content: HTMLElement[]): void {
  const trigger = document.activeElement;
  if (trigger instanceof HTMLElement && trigger.matches('.table-action')) {
    drawerTriggers.set(drawer, trigger);
  }
  drawer.replaceChildren(...content);
  drawer.tabIndex = -1;
  drawer.focus({ preventScroll: true });
  drawer.scrollIntoView({ block: 'start' });
}

export function closeDrawer(drawer: HTMLElement): void {
  drawer.hidden = true;
  drawer.replaceChildren();
  drawerTriggers.get(drawer)?.focus();
  drawerTriggers.delete(drawer);
}

export function advancedFilters(...fields: (HTMLInputElement | HTMLSelectElement)[]): HTMLElement {
  const summary = h('summary');
  const update = (): number => {
    const count = fields.filter((field) => field.value.trim() !== '' && field.value !== 'ALL').length;
    summary.textContent = count === 0 ? 'Bộ lọc nâng cao' : `Bộ lọc nâng cao (${String(count)})`;
    return count;
  };
  const expanded = update() > 0 || !window.matchMedia?.('(max-width: 760px)').matches;
  const panel = h('details', { class: 'advanced-filters', open: expanded }, summary, h('div', { class: 'toolbar toolbar-filters' }, ...fields));
  panel.addEventListener('input', update);
  panel.addEventListener('change', update);
  return panel;
}

export function secondary(label: string): HTMLButtonElement {
  return h('button', { type: 'button', class: 'btn btn-secondary' }, label);
}

export function renderQr(uri: string, size = 208): SVGElement {
  const matrix = encodeQr(uri);
  const quiet = 4;
  const box = String(matrix.size + quiet * 2);
  return svg(
    'svg',
    { viewBox: `0 0 ${box} ${box}`, width: String(size), height: String(size), 'shape-rendering': 'crispEdges', 'aria-hidden': 'true', focusable: 'false' },
    svg('rect', { width: box, height: box, fill: '#FFFFFF' }),
    svg('path', { d: qrPath(matrix, quiet), fill: '#2A2A2E' }),
  );
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

export function formatNumber(value: number): string {
  return value.toLocaleString('vi-VN');
}

export function formatMoney(value: number, opts?: { readonly signed?: boolean; readonly unit?: string }): string {
  const abs = Math.abs(value).toLocaleString('vi-VN');
  const sign = opts?.signed ? (value > 0 ? '+' : value < 0 ? '−' : '') : value < 0 ? '−' : '';
  return `${sign}${abs}${opts?.unit ?? 'đ'}`;
}

export function formatDurationVi(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return String(seconds);
  }
  const s = Math.floor(seconds);
  if (s < 60) {
    return `${s.toLocaleString('vi-VN')} giây`;
  }
  const mins = Math.floor(s / 60);
  if (mins < 60) {
    return `${mins.toLocaleString('vi-VN')} phút`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `${hours} giờ ${remMins} phút` : `${hours} giờ`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days.toLocaleString('vi-VN')} ngày ${remHours} giờ` : `${days.toLocaleString('vi-VN')} ngày`;
}

export function moneyCell(value: number, opts?: { readonly signed?: boolean; readonly unit?: string }): HTMLTableCellElement {
  const tone = opts?.signed ? (value > 0 ? ' money-pos' : value < 0 ? ' money-neg' : '') : '';
  return h('td', { class: `cell-end cell-money${tone}` }, formatMoney(value, opts));
}

export function pageHeader(
  titleText: string,
  opts?: {
    readonly updatedText?: string;
    readonly onRefresh?: () => void;
    readonly refreshLabel?: string;
    readonly refreshDisabled?: boolean;
    readonly extra?: readonly HTMLElement[];
    readonly titleTag?: 'h1' | 'h2';
    readonly titleId?: string;
  },
): HTMLElement {
  const titleEl = h(opts?.titleTag ?? 'h1', { class: 'title', tabindex: '-1', ...(opts?.titleId === undefined ? {} : { id: opts.titleId }) }, titleText);
  const meta: HTMLElement[] = [];
  if (opts?.updatedText) {
    meta.push(h('span', { class: 'updated-stamp' }, opts.updatedText));
  }
  if (opts?.onRefresh) {
    const btn = secondary(opts.refreshLabel ?? 'Làm mới');
    btn.classList.add('btn-inline', 'btn-compact');
    if (opts.refreshDisabled) btn.disabled = true;
    btn.addEventListener('click', opts.onRefresh);
    meta.push(btn);
  }
  if (opts?.extra) {
    meta.push(...opts.extra);
  }
  return h('div', { class: 'content-head' }, titleEl, meta.length > 0 ? h('div', { class: 'content-head-meta' }, ...meta) : undefined);
}

export function codeInput(id: string, errorId: string): HTMLInputElement {
  return h('input', {
    id,
    name: 'code',
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    pattern: '[0-9]*',
    class: 'code-input',
    'aria-describedby': errorId,
    spellcheck: 'false',
    maxlength: '64',
  });
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function stepLabel(text: string): HTMLElement {
  return h('p', { class: 'step-label' }, text);
}
