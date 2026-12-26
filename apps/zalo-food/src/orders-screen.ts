import { checkoutDeps } from './checkout-screen.js';
import { messageOf } from './checkout.js';
import { listOrders, OrderError } from './orders-api.js';
import type { OrderSummary } from './orders-api.js';
import { currentSession } from './auth.js';
import { isBadEnd, statusLabel } from './order-status.js';
import { clearSession } from './session.js';
import { signInPrompt } from './sign-in-prompt.js';
import { formatVnd } from './cart.js';
import { screenBar } from './screens.js';
import type { ScreenContext } from './screens.js';
import { banner, button, chip, emptyState, skeleton } from '../../client-shared/src/components.js';
import { h } from '../../client-shared/src/dom.js';

export function renderOrders(screen: HTMLElement, context: ScreenContext): void {
  const body = h('div', { class: 'c-stack zf-body' });
  const deps = checkoutDeps(context);
  let scope: 'processing' | 'history' = 'processing';
  screen.append(screenBar({ title: 'Đơn của tôi', onBack: () => context.go('#/') }), body);

  const row = (order: OrderSummary): HTMLElement => {
    const card = h('button', { type: 'button', class: 'zf-card' }, h('span', { class: 'zf-card__text' }, h('strong', {}, `Đơn ${order.display_code} · ${order.shop_name}`), h('span', { class: 'c-item__sub' }, formatVnd(order.items_total_vnd))), chip(statusLabel(order.display_status), isBadEnd(order.status) ? 'bad' : 'info'));
    card.addEventListener('click', () => context.go(`#/order/${order.order_id}`));
    return card;
  };

  function draw(): void {
    const tabs = h(
      'div',
      { class: 'zf-tabs' },
      ...(['processing', 'history'] as const).map((name) => {
        const tab = h('button', { type: 'button', class: `zf-tab${scope === name ? ' zf-tab--on' : ''}` }, name === 'processing' ? 'Đang xử lý' : 'Đã xong');
        tab.addEventListener('click', () => {
          scope = name;
          draw();
        });
        return tab;
      }),
    );
    const session = currentSession({ store: context.store, now: deps.auth.now });
    if (session === undefined) {
      body.replaceChildren(...signInPrompt(deps, 'Cần đăng nhập để xem đơn', draw), emptyState({ icon: 'box', title: 'Chưa có đơn nào', text: 'Đơn bạn đặt qua Zalo sẽ hiện ở đây sau khi đăng nhập.', action: { label: 'Xem quán', onClick: () => context.go('#/') } }));
      return;
    }
    body.replaceChildren(tabs, skeleton());
    void listOrders(deps.send, session.token, scope).then(
      (orders) => {
        body.replaceChildren(tabs, ...(orders.length === 0 ? [emptyState({ icon: 'box', title: scope === 'processing' ? 'Không có đơn đang xử lý' : 'Chưa có đơn đã xong' })] : orders.map(row)));
      },
      (error: unknown) => {
        const failure = error instanceof OrderError ? error : new OrderError('network', undefined);
        if (failure.failure === 'signed-out') {
          clearSession(context.store);
          body.replaceChildren(...signInPrompt(deps, 'Phiên đăng nhập đã hết', draw));
          return;
        }
        body.replaceChildren(tabs, banner({ kind: 'error', text: messageOf(failure), action: { label: 'Thử lại', onClick: draw } }), button({ label: 'Về trang chủ', kind: 'secondary', onClick: () => context.go('#/') }));
      },
    );
  }
  draw();
}
