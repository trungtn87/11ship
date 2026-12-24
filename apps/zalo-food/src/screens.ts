import { ApiError, Area, assetUrl, Category, Dish, imageUrl, listAreas, listCategories, listDishes, listRankings, listShops, MenuItem, PAGE_SIZE, readShop, ShopSummary } from './api.js';
import { addressPicker } from './address.js';
import { addItem, changeQuantity, clearCart, formatVnd, itemCount, loadCart, Store, subtotalVnd } from './cart.js';
import { h } from '../../client-shared/src/dom.js';
import { AppBarOptions, appBar, banner, button, chip, emptyState, list, listItem, openDialog, skeleton, toast } from '../../client-shared/src/components.js';

const embedded = /Zalo/i.test(globalThis.navigator?.userAgent ?? '');

function screenBar(options: AppBarOptions): Node {
  if (!embedded) {
    return appBar(options);
  }
  return options.title === '11Food' ? document.createDocumentFragment() : appBar({ title: options.title });
}

export interface ScreenContext {
  readonly store: Store;
  readonly go: (path: string) => void;
  readonly back: () => void;
}

const AREA_KEY = 'zalo-food-area-v1';

const FAILURE_COPY: Record<ApiError['failure'], string> = {
  network: 'Không có kết nối mạng. Vui lòng thử lại.',
  timeout: 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.',
  'not-found': 'Không tìm thấy quán này.',
  unavailable: 'Quán hiện chưa nhận đơn. Vui lòng quay lại sau.',
  invalid: 'Dữ liệu chưa đọc được. Vui lòng thử lại.',
};

function failureBanner(error: unknown, retry: () => void): HTMLElement {
  const failure = error instanceof ApiError ? error.failure : 'invalid';
  return banner({ kind: 'error', text: FAILURE_COPY[failure], action: failure === 'not-found' ? undefined : { label: 'Thử lại', onClick: retry } });
}

function thumb(url: string | undefined, label: string): HTMLElement {
  return url === undefined ? h('span', { class: 'zf-thumb zf-thumb--empty', 'aria-hidden': 'true' }, label.slice(0, 1).toUpperCase()) : h('img', { class: 'zf-thumb', src: url, alt: '', loading: 'lazy' });
}

function cartBar(context: ScreenContext): HTMLElement | undefined {
  const cart = loadCart(context.store);
  if (cart === undefined) {
    return undefined;
  }
  return h('button', { type: 'button', class: 'zf-cartbar' }, `Giỏ hàng · ${itemCount(cart)} món`, h('strong', {}, formatVnd(subtotalVnd(cart))));
}

function mountCartBar(screen: HTMLElement, context: ScreenContext): void {
  screen.querySelector('.zf-cartbar')?.remove();
  const bar = cartBar(context);
  if (bar !== undefined) {
    bar.addEventListener('click', () => context.go('#/cart'));
    screen.append(bar);
  }
}

function openAreaPrompt(context: ScreenContext): void {
  context.store.removeItem(AREA_KEY);
  context.go('#/areas');
}

export function renderAreas(screen: HTMLElement, context: ScreenContext): void {
  const body = h('div', { class: 'c-stack zf-body' }, skeleton());
  screen.append(screenBar({ title: 'Chọn khu vực', onBack: context.store.getItem(AREA_KEY) === null ? undefined : context.back }), body);
  const load = (): void => {
    body.replaceChildren(skeleton());
    listAreas().then(
      (areas: readonly Area[]) =>
        body.replaceChildren(
          areas.length === 0
            ? emptyState({ icon: 'mapPin', title: 'Chưa có khu vực phục vụ' })
            : list(areas.map((area) => listItem({ icon: 'mapPin', title: area.name, onClick: () => {
                context.store.setItem(AREA_KEY, JSON.stringify(area));
                context.go('#/');
              } }))),
        ),
      (error: unknown) => body.replaceChildren(failureBanner(error, load)),
    );
  };
  load();
}

function shopCard(shop: ShopSummary, open: () => void, extra?: string): HTMLElement {
  const sub = extra === undefined ? shop.address_text : `${extra} · ${shop.address_text}`;
  const card = h('button', { type: 'button', class: 'zf-card' }, thumb(shop.logo_url === undefined ? undefined : assetUrl(shop.logo_url), shop.name), h('span', { class: 'zf-card__text' }, h('strong', {}, shop.name), h('span', { class: 'c-item__sub' }, sub)), shop.availability.online ? chip('Đang mở', 'ok') : chip('Đóng cửa', 'warn'));
  card.addEventListener('click', open);
  return card;
}

export function renderHome(screen: HTMLElement, context: ScreenContext): void {
  const saved = context.store.getItem(AREA_KEY);
  let area: Area | undefined;
  try {
    area = saved === null ? undefined : (JSON.parse(saved) as Area);
  } catch {
    area = undefined;
  }
  if (area === undefined || typeof area.service_area_id !== 'string') {
    context.go('#/areas');
    return;
  }
  const areaId = area.service_area_id;
  let tab: 'shops' | 'dishes' = 'shops';
  const results = h('div', { class: 'c-stack' });
  const tabs = h('div', { class: 'zf-tabs', role: 'tablist' });
  const areaButton = button({ label: area.name, kind: 'secondary', compact: true, icon: 'mapPin', onClick: () => openAreaPrompt(context) });
  const search = h('input', { class: 'c-input', type: 'search', placeholder: 'Tìm quán hoặc món', 'aria-label': 'Tìm kiếm', maxlength: '100' });
  const chips = h('div', { class: 'zf-chips' });
  const ranking = h('div', {});
  screen.append(screenBar({ title: '11Food' }), h('div', { class: 'zf-area' }, areaButton), h('div', { class: 'zf-body c-stack' }, search, chips), tabs, h('div', { class: 'zf-body' }, ranking, results));
  let offset = 0;
  let term = '';
  let categoryId = '';
  let generation = 0;
  const loadMore = h('div', {});
  const fetchPage = (): void => {
    const target = tab;
    const current = generation;
    const request = target === 'shops' ? listShops(areaId, term, categoryId, offset) : listDishes(areaId, term, categoryId, offset);
    request.then(
      (page) => {
        if (target !== tab || current !== generation) {
          return;
        }
        loadMore.replaceChildren();
        if (offset === 0 && page.items.length === 0) {
          results.replaceChildren(emptyState({ icon: 'utensils', title: target === 'shops' ? 'Chưa có quán nào' : 'Chưa có món nào' }));
          return;
        }
        if (offset === 0) {
          results.replaceChildren();
        }
        for (const item of page.items) {
          results.append(
            target === 'shops'
              ? shopCard(item as ShopSummary, () => context.go(`#/shop/${(item as ShopSummary).shop_id}`))
              : dishRow(item as Dish, () => context.go(`#/shop/${(item as Dish).shop.shop_id}`)),
          );
        }
        offset += PAGE_SIZE;
        if (page.hasMore) {
          loadMore.replaceChildren(button({ label: 'Xem thêm', kind: 'secondary', onClick: fetchPage }));
          results.append(loadMore);
        }
      },
      (error: unknown) => results.replaceChildren(failureBanner(error, fetchPage)),
    );
  };
  const restart = (): void => {
    generation += 1;
    offset = 0;
    results.replaceChildren(skeleton());
    fetchPage();
  };
  let searchTimer: number | undefined;
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      term = search.value.trim();
      restart();
    }, 400);
  });
  const drawChips = (categories: readonly Category[]): void => {
    const make = (id: string, label: string): HTMLElement => {
      const element = h('button', { type: 'button', class: `zf-tab zf-tab--chip${id === categoryId ? ' zf-tab--on' : ''}` }, label);
      element.addEventListener('click', () => {
        categoryId = id;
        drawChips(categories);
        restart();
      });
      return element;
    };
    chips.replaceChildren(make('', 'Tất cả'), ...categories.map((category) => make(category.category_id, category.name)));
  };
  listCategories().then(drawChips, () => undefined);
  listRankings(areaId).then(
    (dishes) => {
      if (dishes.length > 0) {
        ranking.replaceChildren(h('h3', { class: 'zf-section' }, 'Bán chạy hôm nay'), ...dishes.map((dish) => dishRow(dish, () => context.go(`#/shop/${dish.shop.shop_id}`))));
      }
    },
    () => undefined,
  );
  const select = (next: 'shops' | 'dishes'): void => {
    tab = next;
    generation += 1;
    offset = 0;
    tabs.replaceChildren(
      ...(['shops', 'dishes'] as const).map((id) => {
        const element = h('button', { type: 'button', role: 'tab', class: `zf-tab${id === tab ? ' zf-tab--on' : ''}`, 'aria-selected': id === tab ? 'true' : 'false' }, id === 'shops' ? 'Quán' : 'Món');
        element.addEventListener('click', () => select(id));
        return element;
      }),
    );
    results.replaceChildren(skeleton());
    fetchPage();
  };
  select('shops');
  mountCartBar(screen, context);
}

function dishRow(dish: Dish, open: () => void): HTMLElement {
  const row = h('button', { type: 'button', class: 'zf-card' }, thumb(dish.image_id === null ? undefined : imageUrl(dish.image_id), dish.name), h('span', { class: 'zf-card__text' }, h('strong', {}, dish.name), h('span', { class: 'c-item__sub' }, dish.shop.name)), h('strong', {}, formatVnd(dish.price_vnd)));
  row.addEventListener('click', open);
  return row;
}

export function renderShop(screen: HTMLElement, context: ScreenContext, shopId: string): void {
  const body = h('div', { class: 'c-stack zf-body' }, skeleton());
  screen.append(screenBar({ title: 'Thực đơn', onBack: () => context.go('#/') }), body);
  const load = (): void => {
    body.replaceChildren(skeleton());
    readShop(shopId).then(
      (shop) => {
        body.replaceChildren(
          h('div', {}, h('h2', { class: 'c-h2' }, shop.name), h('p', { class: 'c-lead' }, shop.address_text)),
          shop.availability.online ? chip('Đang mở cửa', 'ok') : banner({ kind: 'warn', text: 'Quán đang đóng cửa. Bạn vẫn xem được thực đơn.' }),
          ...shop.categories.flatMap((category) => [h('h3', { class: 'zf-section' }, category.name), ...category.items.map((item) => menuRow(item, shop, context, screen))]),
        );
      },
      (error: unknown) => body.replaceChildren(failureBanner(error, load)),
    );
  };
  load();
  mountCartBar(screen, context);
}

function menuRow(item: MenuItem, shop: { shop_id: string; name: string }, context: ScreenContext, screen: HTMLElement): HTMLElement {
  const add = button({ label: 'Thêm', kind: 'secondary', compact: true, icon: 'plus' });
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
          { label: 'Xoá giỏ cũ', onClick: () => {
            clearCart(context.store);
            addItem(context.store, owner, line);
            mountCartBar(screen, context);
          } },
        ],
      });
    }
  });
  return h('div', { class: 'zf-card zf-card--static' }, thumb(item.image_id === null ? undefined : imageUrl(item.image_id), item.name), h('span', { class: 'zf-card__text' }, h('strong', {}, item.name), item.description === null ? undefined : h('span', { class: 'c-item__sub' }, item.description), h('strong', {}, formatVnd(item.price_vnd))), add);
}

export function renderCart(screen: HTMLElement, context: ScreenContext): void {
  const body = h('div', { class: 'c-stack zf-body' });
  const destination = addressPicker();
  screen.append(screenBar({ title: 'Giỏ hàng', onBack: context.back }), body);
  const draw = (): void => {
    const cart = loadCart(context.store);
    if (cart === undefined) {
      body.replaceChildren(emptyState({ icon: 'box', title: 'Giỏ hàng trống', action: { label: 'Xem quán', onClick: () => context.go('#/') } }));
      return;
    }
    const rows = cart.lines.map((line) => {
      const minus = button({ label: '−', kind: 'secondary', compact: true, onClick: () => { changeQuantity(context.store, line.itemId, -1); draw(); } });
      const plus = button({ label: '+', kind: 'secondary', compact: true, onClick: () => { changeQuantity(context.store, line.itemId, 1); draw(); } });
      return h('div', { class: 'zf-card zf-card--static' }, h('span', { class: 'zf-card__text' }, h('strong', {}, line.name), h('span', { class: 'c-item__sub' }, formatVnd(line.priceVnd))), minus, h('span', { class: 'zf-qty' }, String(line.quantity)), plus);
    });
    const field = (label: string, name: string, type = 'text'): HTMLElement => h('label', { class: 'zf-field' }, label, h('input', { class: 'c-input', name, type, autocomplete: 'off' }));
    const submit = button({ label: 'Đặt hàng (COD)', onClick: () => {
      const place = destination.read();
      toast(place.text === '' && place.latitude === undefined ? 'Hãy nhập địa chỉ hoặc chọn trên bản đồ.' : place.covered === false ? 'Địa chỉ nằm ngoài khu vực phục vụ.' : 'Bản thử: chưa gửi đơn.');
    } });
    body.replaceChildren(
      h('h2', { class: 'c-h2' }, cart.shopName),
      ...rows,
      h('p', { class: 'zf-total' }, 'Tạm tính ', h('strong', {}, formatVnd(subtotalVnd(cart)))),
      banner({ kind: 'info', title: 'Bản chạy thử', text: 'Màn này chỉ là giao diện, đơn chưa được gửi. Phí ship do quán và tài xế xác nhận, thanh toán khi nhận hàng.' }),
      field('Họ tên', 'name'),
      field('Số điện thoại', 'phone', 'tel'),
      destination.element,
      field('Ghi chú', 'note'),
      submit,
      button({ label: 'Xoá giỏ hàng', kind: 'danger-outline', onClick: () => { clearCart(context.store); draw(); } }),
    );
  };
  draw();
}
