import type { Failure } from '../core/accounts.js';
import { commandFailureText } from '../core/commands.js';
import { ConfigSource } from '../core/config.js';
import {
  DishContent,
  lineError,
  MODERATION_REFUSAL,
  ModerationCommand,
  ModerationResult,
  ModerationSource,
  normalizeLine,
  PendingDish,
  PENDING_PAGE_SIZE,
  REASON_MAX,
  STALE_CODES,
  STALE_NOTICE,
  SWITCH_OFF_NOTICE,
  Term,
  TERM_KIND_LABEL,
  TERM_KINDS,
  TERM_MAX,
  TermKind,
} from '../core/moderation.js';
import { formatVnd } from '../core/shops.js';
import { DialogHandle, openDialog } from './dialog.js';
import { formatDateTime, h, message, primary, secondary, setMessage } from './dom.js';
import { icon } from './icons.js';
import { emptyPanel, failurePanel, notWiredPanel, skeleton } from './states.js';

export interface ModerationHost {
  readonly source: ModerationSource;
  readonly config: ConfigSource;
  readonly newKey: () => string;
  readonly onSessionLost: () => void;
  readonly onForbidden: () => void;
  readonly login: () => void;
  readonly home: () => void;
}

type Tab = 'pending' | 'terms';
const TABS: ReadonlyArray<readonly [Tab, string]> = [['pending', 'Chờ duyệt'], ['terms', 'Từ khóa']];

interface Ask {
  readonly title: string;
  readonly description: string;
  readonly confirm: string;
  readonly danger: boolean;
  readonly reason?: boolean;
  readonly command: (reason: string) => ModerationCommand;
  readonly done: string;
}

export class ModerationView {
  readonly #banner = message('warning', 'moderation-switch');
  readonly #notice = message('notice', 'moderation-notice');
  readonly #panel = h('div', { class: 'tab-panel', role: 'tabpanel' });
  readonly #tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Duyệt món' });
  #tab: Tab = 'pending';
  #page = 1;
  #latest = 0;
  #handle: DialogHandle | undefined;
  #disposed = false;
  #adding: Extract<ModerationCommand, { name: 'add-term' }> | undefined;

  constructor(
    root: HTMLElement,
    private readonly host: ModerationHost,
  ) {
    const refresh = h('button', { type: 'button', class: 'btn btn-secondary btn-inline' }, icon('refresh', 18), 'Làm mới');
    refresh.addEventListener('click', () => {
      setMessage(this.#notice, undefined);
      void this.load();
    });
    for (const [tab, label] of TABS) {
      const button = h('button', { type: 'button', class: 'tab', role: 'tab', id: `moderation-tab-${tab}` }, label);
      button.addEventListener('click', () => {
        this.#tab = tab;
        setMessage(this.#notice, undefined);
        void this.#loadTab();
      });
      this.#tabs.append(button);
    }
    root.replaceChildren(
      h(
        'section',
        { class: 'content content-wide', 'aria-labelledby': 'moderation-title' },
        h(
          'header',
          { class: 'page-head' },
          h('div', {}, h('h1', { class: 'title', tabindex: '-1', id: 'moderation-title' }, 'Duyệt món'), h('p', { class: 'lead lead-last' }, 'Duyệt món mới và món sửa tên, ảnh, mô tả trước khi khách thấy; quản lý từ khóa lọc tự động.')),
          refresh,
        ),
        this.#banner,
        this.#notice,
        this.#tabs,
        this.#panel,
      ),
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#close();
  }

  async load(): Promise<void> {
    void this.#loadSwitch();
    await this.#loadTab();
  }

  async #loadSwitch(): Promise<void> {
    const read = await this.host.config.read();
    if (this.#disposed || read.kind !== 'ready') {
      return;
    }
    const value = read.groups.find((group) => group.key === 'menu_moderation')?.values.find((entry) => entry.key === 'menu_moderation_enabled')?.value;
    setMessage(this.#banner, value === false ? SWITCH_OFF_NOTICE : undefined);
  }

  #failed(read: { readonly failure: Failure; readonly retryAfterSec?: number }): void {
    if (read.failure === 'session-expired') {
      this.host.onSessionLost();
    } else if (read.failure === 'forbidden') {
      this.host.onForbidden();
    }
    this.#panel.replaceChildren(failurePanel(read.failure, { retry: () => void this.#loadTab(), login: this.host.login, home: this.host.home }, read.retryAfterSec));
  }

  async #loadTab(): Promise<void> {
    const token = ++this.#latest;
    for (const button of Array.from(this.#tabs.children)) {
      const active = button.id === `moderation-tab-${this.#tab}`;
      button.classList.toggle('tab-active', active);
      button.setAttribute('aria-selected', String(active));
    }
    this.#panel.replaceChildren(skeleton(4));
    if (this.#tab === 'terms') {
      const read = await this.host.source.terms();
      if (this.#disposed || token !== this.#latest) {
        return;
      }
      if (read.kind === 'ready') {
        this.#panel.replaceChildren(...TERM_KINDS.map((kind) => this.#termBlock(kind, read.terms.filter((term) => term.kind === kind))));
      } else if (read.kind === 'failed') {
        this.#failed(read);
      } else {
        this.#panel.replaceChildren(notWiredPanel(read.reason));
      }
      return;
    }
    const read = await this.host.source.pending(this.#page);
    if (this.#disposed || token !== this.#latest) {
      return;
    }
    if (read.kind === 'failed') {
      this.#failed(read);
      return;
    }
    if (read.kind === 'not-wired') {
      this.#panel.replaceChildren(notWiredPanel(read.reason));
      return;
    }
    const pages = Math.max(1, Math.ceil(read.total / PENDING_PAGE_SIZE));
    if (read.items.length === 0 && this.#page > pages) {
      this.#page = pages;
      void this.#loadTab();
      return;
    }
    if (read.items.length === 0) {
      this.#panel.replaceChildren(emptyPanel('Không có món chờ duyệt', 'Món cần xem sẽ xuất hiện ở đây. Bấm “Làm mới” để tải lại.'));
      return;
    }
    this.#panel.replaceChildren(this.#table(read.items), ...(pages > 1 ? [this.#pager(read.total, pages)] : []));
  }

  #pager(total: number, pages: number): HTMLElement {
    const step = (label: string, delta: number, disabled: boolean): HTMLButtonElement => {
      const button = secondary(label);
      button.disabled = disabled;
      button.addEventListener('click', () => {
        this.#page += delta;
        void this.#loadTab();
      });
      return button;
    };
    return h(
      'nav',
      { class: 'pager', 'aria-label': 'Phân trang' },
      h('p', { class: 'pager-text' }, `${String(total)} món chờ duyệt · Trang ${String(this.#page)}/${String(pages)}`),
      h('div', { class: 'pager-buttons' }, step('Trước', -1, this.#page <= 1), step('Sau', 1, this.#page >= pages)),
    );
  }

  #content(dish: DishContent): HTMLElement {
    const photo = dish.imageUrl === null ? h('span', { class: 'cell-sub' }, 'Không ảnh') : h('img', { class: 'menu-thumb', src: dish.imageUrl, alt: `Ảnh ${dish.name}`, loading: 'lazy' });
    return h(
      'div',
      { class: 'moderation-dish' },
      photo,
      h('span', { class: 'row-name' }, dish.name),
      h('span', { class: 'cell-sub' }, dish.description ?? 'Không có mô tả'),
      h('span', { class: 'cell-sub' }, `${formatVnd(dish.priceVnd)} · ${dish.categoryName}`),
    );
  }

  #table(items: readonly PendingDish[]): HTMLElement {
    const columns = ['Quán', 'Đang bán', 'Đề xuất', 'Lý do nghi ngờ', 'Gửi lúc', 'Thao tác'];
    const head = h('tr', {}, ...columns.map((label) => h('th', { scope: 'col', class: label === 'Thao tác' ? 'cell-end' : '' }, label)));
    const rows = items.map((item) => {
      const approve = primary('Duyệt', 'button');
      approve.classList.add('btn-inline');
      const reject = h('button', { type: 'button', class: 'btn btn-danger btn-inline' }, 'Từ chối');
      const description = `${item.proposed.name} · ${item.shopName}`;
      approve.addEventListener('click', () => this.#ask({ title: 'Duyệt món', description, confirm: 'Duyệt', danger: false, done: 'Đã duyệt món.', command: () => ({ name: 'approve', itemId: item.itemId, version: item.version, key: this.host.newKey() }) }));
      reject.addEventListener('click', () => this.#ask({ title: 'Từ chối món', description, confirm: 'Từ chối', danger: true, reason: true, done: 'Đã từ chối món.', command: (reason) => ({ name: 'reject', itemId: item.itemId, version: item.version, reason, key: this.host.newKey() }) }));
      return h(
        'tr',
        {},
        h('td', { 'data-label': 'Quán', class: 'cell-name' }, item.shopName),
        h('td', { 'data-label': 'Đang bán' }, item.live === null ? h('span', { class: 'badge badge-wait' }, 'Món mới') : this.#content(item.live)),
        h('td', { 'data-label': 'Đề xuất' }, this.#content(item.proposed), item.categoryNote === null ? undefined : h('span', { class: 'cell-sub' }, item.categoryNote)),
        h('td', { 'data-label': 'Lý do nghi ngờ' }, item.suspectReason ?? 'Không có'),
        h('td', { 'data-label': 'Gửi lúc' }, formatDateTime(item.createdAt)),
        h('td', { 'data-label': 'Thao tác', class: 'cell-end' }, h('span', { class: 'table-actions' }, approve, reject)),
      );
    });
    return h('div', { class: 'table-card' }, h('table', { class: 'table' }, h('caption', { class: 'sr-only' }, 'Món chờ duyệt'), h('thead', {}, head), h('tbody', {}, ...rows)));
  }

  #termBlock(kind: TermKind, terms: readonly Term[]): HTMLElement {
    const label = TERM_KIND_LABEL[kind];
    const input = h('input', { id: `term-${kind}`, type: 'text', class: 'search-input', autocomplete: 'off', 'aria-label': `Thêm ${label.title.toLowerCase()}` });
    const error = message('error', `term-error-${kind}`);
    const add = primary('Thêm');
    add.classList.add('btn-inline');
    const form = h('form', { class: 'moderation-add', novalidate: '' }, input, add);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.#addTerm(kind, input.value, add, error);
    });
    const list = terms.map((term) => {
      const remove = secondary('Xóa');
      remove.classList.add('btn-inline');
      remove.setAttribute('aria-label', `Xóa từ ${term.term}`);
      remove.addEventListener('click', () => this.#ask({ title: 'Xóa từ khóa', description: `Xóa “${term.term}” khỏi danh sách ${label.title.toLowerCase()}?`, confirm: 'Xóa', danger: true, done: 'Đã xóa từ khóa.', command: () => ({ name: 'remove-term', termId: term.id, key: this.host.newKey() }) }));
      return h('li', { class: 'moderation-term' }, h('span', {}, term.term), remove);
    });
    return h(
      'section',
      { class: 'detail-block', 'data-kind': kind },
      h('h2', { class: 'subtitle' }, `${label.title} (${String(terms.length)})`),
      h('p', { class: 'hint' }, label.hint),
      form,
      error,
      list.length === 0 ? h('p', { class: 'hint' }, 'Chưa có từ nào.') : h('ul', { class: 'plain-list' }, ...list),
    );
  }

  async #addTerm(kind: TermKind, raw: string, button: HTMLButtonElement, error: HTMLElement): Promise<void> {
    const invalid = lineError(raw, TERM_MAX, 'từ khóa');
    if (invalid !== null) {
      setMessage(error, invalid);
      return;
    }
    setMessage(this.#notice, undefined);
    const term = normalizeLine(raw);
    const command = this.#adding?.kind === kind && this.#adding.term === term ? this.#adding : { name: 'add-term' as const, kind, term, key: this.host.newKey() };
    this.#adding = command;
    button.disabled = true;
    setMessage(error, undefined);
    const result = await this.host.source.command(command);
    if (this.#disposed) {
      return;
    }
    button.disabled = false;
    if (result.kind !== 'unknown') {
      this.#adding = undefined;
    }
    if (result.kind === 'ok') {
      setMessage(this.#notice, 'Đã thêm từ khóa.');
      void this.#loadTab();
    } else if (result.kind === 'duplicate') {
      setMessage(error, 'Từ này đã có trong danh sách.');
    } else if (!this.#redirected(result)) {
      setMessage(error, commandFailureText(result, MODERATION_REFUSAL));
    }
  }

  #redirected(result: ModerationResult): boolean {
    if (result.kind === 'session-expired') {
      this.host.onSessionLost();
      return true;
    }
    if (result.kind === 'forbidden') {
      this.host.onForbidden();
    }
    return false;
  }

  #close(): void {
    this.#handle?.close();
    this.#handle = undefined;
  }

  #ask(ask: Ask): void {
    const input = h('textarea', { id: 'moderation-reason', class: 'textarea', rows: '3', maxlength: String(REASON_MAX) });
    const error = message('error', 'moderation-command-error');
    const cancel = secondary('Hủy');
    const confirm = ask.danger ? h('button', { type: 'button', class: 'btn btn-danger-solid' }, ask.confirm) : primary(ask.confirm, 'button');
    let command: ModerationCommand | undefined;
    let sending = false;
    const dismiss = (): void => {
      if (sending) {
        return;
      }
      const unsettled = command !== undefined;
      this.#close();
      if (unsettled) {
        void this.#loadTab();
      }
    };
    const submit = async (): Promise<void> => {
      if (command === undefined) {
        const invalid = ask.reason === true ? lineError(input.value, REASON_MAX, 'lý do') : null;
        if (invalid !== null) {
          setMessage(error, invalid);
          return;
        }
        command = ask.command(normalizeLine(input.value));
      }
      sending = true;
      confirm.disabled = cancel.disabled = input.disabled = true;
      setMessage(error, undefined);
      const result = await this.host.source.command(command);
      if (this.#disposed) {
        return;
      }
      sending = false;
      confirm.disabled = cancel.disabled = false;
      const stale = result.kind === 'conflict' || (result.kind === 'refused' && STALE_CODES.includes(result.code));
      if (result.kind === 'ok' || stale) {
        this.#close();
        setMessage(this.#notice, stale ? STALE_NOTICE : ask.done);
        void this.#loadTab();
        return;
      }
      if (this.#redirected(result) || result.kind === 'duplicate') {
        return;
      }
      if (result.kind === 'unknown') {
        confirm.textContent = 'Thử lại';
      } else {
        command = undefined;
        input.disabled = false;
      }
      setMessage(error, commandFailureText(result, MODERATION_REFUSAL));
    };
    input.addEventListener('input', () => setMessage(error, undefined));
    confirm.addEventListener('click', () => void submit());
    cancel.addEventListener('click', dismiss);
    this.#close();
    this.#handle = openDialog({
      title: ask.title,
      description: ask.description,
      onDismiss: dismiss,
      body: [...(ask.reason === true ? [h('div', { class: 'field' }, h('label', { for: 'moderation-reason', class: 'label' }, `Lý do (bắt buộc, tối đa ${String(REASON_MAX)} ký tự)`), input)] : []), error],
      actions: [cancel, confirm],
    });
  }
}
