import { formatVnd } from './cart.js';
import { checkoutDeps } from './checkout-screen.js';
import { messageOf } from './checkout.js';
import { OrderError, readOrder } from './orders-api.js';
import type { OrderView } from './orders-api.js';
import { currentSession } from './auth.js';
import { callShop } from './zalo.js';
import { screenBar } from './screens.js';
import type { ScreenContext } from './screens.js';
import { banner, button, chip, emptyState, skeleton } from '../../client-shared/src/components.js';
import { h } from '../../client-shared/src/dom.js';

export function renderOrder(screen: HTMLElement, context: ScreenContext, orderId: string): void {
  const body = h('div', { class: 'c-stack zf-body' });
  const deps = checkoutDeps(context);
  screen.append(screenBar({ title: 'Đơn của bạn', onBack: () => context.go('#/') }), body);

  const show = (order: OrderView): void => {
    const fee = order.money.fee.fee_vnd;
    body.replaceChildren(
      h('h2', { class: 'c-h2' }, `Đơn ${order.display_code}`),
      chip(order.display_status, order.status === 'CANCELLED' ? 'bad' : 'info'),
      h('p', {}, order.shop.name),
      ...order.items.filter((item) => !item.removed).map((item) => h('p', { class: 'zf-total' }, `${item.quantity} × ${item.name}`, h('strong', {}, formatVnd(item.line_total_vnd)))),
      h('p', { class: 'zf-total' }, 'Tiền món', h('strong', {}, formatVnd(order.money.items_total_vnd))),
      h('p', { class: 'zf-total' }, 'Phí ship', h('strong', {}, fee === null ? 'Quán sẽ báo' : formatVnd(fee))),
      h('p', {}, `Giao tới: ${order.recipient.address_text}`),
      banner({ kind: 'info', title: 'Thanh toán tiền mặt (COD)', text: 'Bạn trả tiền khi nhận hàng.' }),
      ...(order.shop.phone === null ? [] : [button({ label: 'Gọi quán', kind: 'secondary', onClick: () => { void callShop(order.shop.phone as string); } })]),
      button({ label: 'Làm mới', kind: 'secondary', onClick: load }),
    );
  };

  function load(): void {
    const session = currentSession({ store: context.store, now: deps.auth.now });
    if (session === undefined) {
      body.replaceChildren(emptyState({ icon: 'box', title: 'Cần đăng nhập để xem đơn', action: { label: 'Về trang chủ', onClick: () => context.go('#/') } }));
      return;
    }
    body.replaceChildren(skeleton());
    void readOrder(deps.send, session.token, orderId).then(show, (error: unknown) => {
      const failure = error instanceof OrderError ? error : new OrderError('network', undefined);
      body.replaceChildren(banner({ kind: 'error', text: messageOf(failure), action: { label: 'Thử lại', onClick: load } }));
    });
  }
  load();
}
