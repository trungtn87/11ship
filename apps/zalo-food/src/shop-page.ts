import { assetUrl, imageUrl, MenuItem, readShop, ShopHours, ShopMenu } from './api.js';
import { addItem, clearCart, formatVnd } from './cart.js';
import { h } from '../../client-shared/src/dom.js';
import { banner, button, chip, openDialog, skeleton, toast } from '../../client-shared/src/components.js';
import { embedded, failureBanner, mountCartBar, ScreenContext, screenBar } from './screens.js';
import { callShop, shareShop } from './zalo.js';

const DAY_LABELS = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];

function clock(minute: number): string {
  const normalized = minute % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
}

function span(interval: ShopHours): string {
  return `${clock(interval.start_minute)} – ${clock(interval.end_minute)}${interval.end_day_offset > 0 ? ' (+1)' : ''}`;
}

function isoWeekday(date: Date): number {
  return date.getDay() === 0 ? 7 : date.getDay();
}

function todayHours(hours: readonly ShopHours[] | undefined): string | undefined {
  if (hours === undefined || hours.length === 0) {
    return undefined;
  }
  const today = hours.filter((interval) => interval.weekday === isoWeekday(new Date()));
  return today.length === 0 ? 'Hôm nay nghỉ' : `Hôm nay ${today.map(span).join(', ')}`;
}

function weeklyHours(hours: readonly ShopHours[]): HTMLElement {
  const rows = DAY_LABELS.map((label, index) => {
    const day = hours.filter((interval) => interval.weekday === index + 1);
    return h('div', { class: 'zf-hours__row' }, h('span', {}, label), h('span', {}, day.length === 0 ? 'Nghỉ' : day.map(span).join(', ')));
  });
  return h('section', { class: 'zf-hours' }, h('h3', { class: 'zf-section' }, 'Giờ mở cửa'), ...rows);
}

function cover(shop: ShopMenu): HTMLElement {
  const banner = shop.banner_url === undefined ? h('div', { class: 'zf-cover zf-cover--plain' }) : h('div', { class: 'zf-cover' }, h('img', { src: assetUrl(shop.banner_url), alt: '' }));
  const logo = shop.logo_url === undefined ? h('span', { class: 'zf-logo zf-logo--empty', 'aria-hidden': 'true' }, shop.name.slice(0, 1).toUpperCase()) : h('img', { class: 'zf-logo', src: assetUrl(shop.logo_url), alt: '' });
  return h('div', { class: 'zf-hero' }, banner, logo);
}

function actions(shop: ShopMenu): HTMLElement {
  const share = button({ label: 'Chia sẻ quán', kind: 'secondary', compact: true });
  share.addEventListener('click', () => {
    void shareShop(shop.shop_id, shop.name, shop.address_text).then((result) => {
      if (result === 'copied') {
        toast('Đã sao chép liên kết quán.');
      } else if (result === 'failed') {
        toast('Chưa chia sẻ được. Bạn thử lại nhé.');
      }
    });
  });
  const phone = shop.contact?.phone ?? null;
  const row = h('div', { class: 'zf-actions' }, share);
  if (phone !== null) {
    const call = button({ label: 'Gọi quán', kind: 'secondary', compact: true });
    call.addEventListener('click', () => void callShop(phone));
    row.append(call);
  }
  return row;
}

function header(shop: ShopMenu): HTMLElement {
  const hoursToday = todayHours(shop.hours);
  return h(
    'section',
    { class: 'zf-info' },
    h('h2', { class: 'c-h2 zf-info__name' }, shop.name),
    h('p', { class: 'c-item__sub' }, shop.address_text),
    h('div', { class: 'zf-info__meta' }, shop.availability.online ? chip('Đang mở cửa', 'ok') : chip('Đóng cửa', 'warn'), hoursToday === undefined ? undefined : h('span', { class: 'c-item__sub' }, hoursToday)),
    actions(shop),
  );
}

function menuItem(item: MenuItem, shop: ShopMenu, context: ScreenContext, screen: HTMLElement): HTMLElement {
  const open = shop.availability.online;
  const add = button({ label: open ? 'Thêm' : 'Đóng cửa', kind: 'secondary', compact: true, icon: open ? 'plus' : undefined });
  if (!open) {
    add.setAttribute('disabled', 'true');
  }
  const line = { itemId: item.item_id, name: item.name, priceVnd: item.price_vnd };
  const owner = { shopId: shop.shop_id, shopName: shop.name };
  add.addEventListener('click', () => {
    const outcome = addItem(context.store, owner, line);
    if (outcome.kind === 'ok') {
      mountCartBar(screen, context);
    } else if (outcome.kind === 'limit') {
      toast('Đã đạt số lượng tối đa.');
    } else {
      openDialog({
        title: 'Giỏ đang có món của quán khác',
        text: 'Bạn muốn xoá giỏ cũ và bắt đầu giỏ mới ở quán này?',
        actions: [
          { label: 'Giữ giỏ cũ', kind: 'secondary' },
          {
            label: 'Xoá giỏ cũ',
            onClick: () => {
              clearCart(context.store);
              addItem(context.store, owner, line);
              mountCartBar(screen, context);
            },
          },
        ],
      });
    }
  });
  const sold = item.sold_count !== undefined && item.sold_count > 0 ? `Đã bán ${item.sold_count}` : undefined;
  return h(
    'div',
    { class: 'zf-dish' },
    h('span', { class: 'zf-card__text' }, h('strong', {}, item.name), item.description === null ? undefined : h('span', { class: 'zf-dish__desc' }, item.description), sold === undefined ? undefined : h('span', { class: 'c-item__sub' }, sold), h('strong', { class: 'zf-dish__price' }, formatVnd(item.price_vnd))),
    h('div', { class: 'zf-dish__side' }, item.image_id === null ? undefined : h('img', { class: 'zf-dish__img', src: imageUrl(item.image_id), alt: '', loading: 'lazy' }), add),
  );
}

function categoryTabs(shop: ShopMenu, sections: ReadonlyMap<string, HTMLElement>): HTMLElement {
  const stickyTop = embedded ? 0 : 56;
  const bar = h('nav', { class: 'zf-cats', 'aria-label': 'Danh mục món' });
  bar.style.top = `${stickyTop}px`;
  const buttons = new Map<string, HTMLElement>();
  for (const category of shop.categories) {
    const tab = h('button', { type: 'button', class: 'zf-cat' }, category.name);
    tab.addEventListener('click', () => {
      const target = sections.get(category.category_id);
      if (target !== undefined) {
        const offset = bar.getBoundingClientRect().height + stickyTop + 4;
        window.scrollTo({ top: window.scrollY + target.getBoundingClientRect().top - offset, behavior: 'smooth' });
      }
    });
    buttons.set(category.category_id, tab);
    bar.append(tab);
  }
  const mark = (): void => {
    const line = bar.getBoundingClientRect().bottom + 8;
    let current = shop.categories[0]?.category_id;
    for (const category of shop.categories) {
      const section = sections.get(category.category_id);
      if (section !== undefined && section.getBoundingClientRect().top <= line) {
        current = category.category_id;
      }
    }
    for (const [id, tab] of buttons) {
      tab.classList.toggle('zf-cat--on', id === current);
      if (id === current && tab.classList.contains('zf-cat--on')) {
        const left = tab.offsetLeft - bar.clientWidth / 2 + tab.clientWidth / 2;
        if (Math.abs(bar.scrollLeft - left) > bar.clientWidth / 3) {
          bar.scrollTo({ left, behavior: 'smooth' });
        }
      }
    }
  };
  window.addEventListener('scroll', mark, { passive: true });
  window.addEventListener('hashchange', () => window.removeEventListener('scroll', mark), { once: true });
  queueMicrotask(mark);
  return bar;
}

export function renderShop(screen: HTMLElement, context: ScreenContext, shopId: string): void {
  const body = h('div', { class: 'zf-shop' }, skeleton());
  screen.append(screenBar({ title: 'Thực đơn', onBack: () => context.go('#/') }), body);
  const load = (): void => {
    body.replaceChildren(skeleton());
    readShop(shopId).then(
      (shop) => {
        const sections = new Map<string, HTMLElement>();
        const blocks = shop.categories.map((category) => {
          const section = h('section', { class: 'zf-menu__group' }, h('h3', { class: 'zf-section' }, category.name), ...category.items.map((item) => menuItem(item, shop, context, screen)));
          sections.set(category.category_id, section);
          return section;
        });
        const parts: (Node | undefined)[] = [
          cover(shop),
          header(shop),
          shop.availability.online ? undefined : h('div', { class: 'zf-body' }, banner({ kind: 'warn', text: 'Quán đang đóng cửa. Bạn vẫn xem được thực đơn.' })),
          shop.categories.length === 0 ? h('p', { class: 'zf-body c-item__sub' }, 'Quán chưa có món nào.') : categoryTabs(shop, sections),
          h('div', { class: 'zf-menu' }, ...blocks),
          shop.hours === undefined || shop.hours.length === 0 ? undefined : weeklyHours(shop.hours),
          h('div', { class: 'zf-spacer' }),
        ];
        body.replaceChildren(...parts.filter((part): part is Node => part !== undefined));
      },
      (error: unknown) => body.replaceChildren(failureBanner(error, load)),
    );
  };
  load();
  mountCartBar(screen, context);
}
