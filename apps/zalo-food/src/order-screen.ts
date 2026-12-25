import { formatVnd } from './cart.js';
import { checkoutDeps } from './checkout-screen.js';
import { messageOf } from './checkout.js';
import { cancelOrder, decideFee, feeQuestionOf, OrderError, readOrder } from './orders-api.js';
import type { OrderView } from './orders-api.js';
import { currentSession } from './auth.js';
import { callShop } from './zalo.js';
import { screenBar } from './screens.js';
import type { ScreenContext } from './screens.js';
import { banner, button, chip, emptyState, setBusy, skeleton, toast } from '../../client-shared/src/components.js';
import { h } from '../../client-shared/src/dom.js';

export const REFRESH_MS = 15_000;
const ENDED = new Set(['CANCELLED', 'REJECTED', 'COMPLETED', 'DELIVERED', 'EXPIRED']);

export function renderOrder(screen: HTMLElement, context: ScreenContext, orderId: string): void {
  const body = h('div', { class: 'c-stack zf-body' });
  const deps = checkoutDeps(context);
  let timer: ReturnType<typeof setInterval> | undefined;
  screen.append(screenBar({ title: 'Đơn của bạn', onBack: () => context.go('#/orders') }), body);

  const token = (): string | undefined => currentSession({ store: context.store, now: deps.auth.now })?.token;

  const fail = (error: unknown, retry: () => void): void => {
    const failure = error instanceof OrderError ? error : new OrderError('network', undefined);
    body.replaceChildren(banner({ kind: 'error', text: messageOf(failure), action: { label: 'Thử lại', onClick: retry } }));
  };

  const act = (trigger: HTMLButtonElement, idle: string, busy: string, run: (session: string) => Promise<OrderView>): void => {
    const session = token();
    if (session === undefined) {
      toast('Phiên đăng nhập đã hết. Hãy mở lại từ trang chủ.');
      return;
    }
    setBusy(trigger, true, idle, busy);
    void run(session).then(show, (error: unknown) => {
      setBusy(trigger, false, idle, busy);
      toast(messageOf(error instanceof OrderError ? error : new OrderError('network', undefined)));
      load(false);
    });
  };

  function show(order: OrderView): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    if (!ENDED.has(order.status)) {
      timer = setInterval(() => {
        if (!screen.isConnected) {
          clearInterval(timer);
          return;
        }
        load(false);
      }, REFRESH_MS);
    }
    const fee = order.money.fee.fee_vnd;
    const question = feeQuestionOf(order);
    const blocks: Node[] = [];
    if (question !== undefined) {
      const accept = button({ label: `Đồng ý phí ship ${formatVnd(question.offeredVnd)}`, onClick: () => act(accept, `Đồng ý phí ship ${formatVnd(question.offeredVnd)}`, 'Đang gửi…', (session) => decideFee(deps.send, session, order.order_id, question, true, deps.newKey())) });
      blocks.push(banner({ kind: 'warn', title: 'Phí ship cần bạn xác nhận', text: `Quán đề nghị phí ship ${formatVnd(question.offeredVnd)}${question.currentVnd === null ? '' : ` (dự kiến ${formatVnd(question.currentVnd)})`}.` }), accept);
      if (question.canDecline) {
        const decline = button({ label: 'Không đồng ý', kind: 'danger-outline', onClick: () => act(decline, 'Không đồng ý', 'Đang gửi…', (session) => decideFee(deps.send, session, order.order_id, question, false, deps.newKey())) });
        blocks.push(decline);
      }
    }
    if (order.can.cancel) {
      const cancel = button({ label: 'Huỷ đơn', kind: 'danger-outline', onClick: () => {
        if (globalThis.confirm('Huỷ đơn này?')) {
          act(cancel, 'Huỷ đơn', 'Đang huỷ…', (session) => cancelOrder(deps.send, session, order.order_id, order.version, deps.newKey()));
        }
      } });
      blocks.push(cancel);
    }
    body.replaceChildren(
      h('h2', { class: 'c-h2' }, `Đơn ${order.display_code}`),
      chip(order.display_status, order.status === 'CANCELLED' || order.status === 'REJECTED' ? 'bad' : 'info'),
      h('p', {}, order.shop.name),
      ...order.items.filter((item) => !item.removed).map((item) => h('p', { class: 'zf-total' }, `${item.quantity} × ${item.name}`, h('strong', {}, formatVnd(item.line_total_vnd)))),
      h('p', { class: 'zf-total' }, 'Tiền món', h('strong', {}, formatVnd(order.money.items_total_vnd))),
      h('p', { class: 'zf-total' }, 'Phí ship', h('strong', {}, fee === null ? 'Quán sẽ báo' : formatVnd(fee))),
      h('p', {}, `Giao tới: ${order.recipient.address_text}`),
      banner({ kind: 'info', title: 'Thanh toán tiền mặt (COD)', text: 'Bạn trả tiền khi nhận hàng.' }),
      ...blocks,
      ...(order.shop.phone === null ? [] : [button({ label: 'Gọi quán', kind: 'secondary', onClick: () => { void callShop(order.shop.phone as string); } })]),
      button({ label: 'Làm mới', kind: 'secondary', onClick: () => load(true) }),
    );
  }

  function load(visible: boolean): void {
    const session = token();
    if (session === undefined) {
      body.replaceChildren(emptyState({ icon: 'box', title: 'Cần đăng nhập để xem đơn', action: { label: 'Về trang chủ', onClick: () => context.go('#/') } }));
      return;
    }
    if (visible) {
      body.replaceChildren(skeleton());
    }
    void readOrder(deps.send, session, orderId).then(show, (error: unknown) => {
      if (visible || body.childElementCount === 0) {
        fail(error, () => load(true));
      }
    });
  }
  load(true);
}
