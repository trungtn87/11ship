import { addressPicker } from './address.js';
import { signIn } from './auth.js';
import { changeQuantity, clearCart, formatVnd, loadCart, subtotalVnd } from './cart.js';
import type { Cart } from './cart.js';
import { feeLine, messageOf, prepareOrder, submitOrder, totalLine } from './checkout.js';
import type { CheckoutDeps } from './checkout.js';
import type { Draft, Preview } from './orders-api.js';
import { sendPlain, sendReal } from './orders-transport.js';
import { screenBar } from './screens.js';
import type { ScreenContext } from './screens.js';
import { zaloCredentials } from './zalo.js';
import { banner, button, emptyState, setBusy, toast } from '../../client-shared/src/components.js';
import { h } from '../../client-shared/src/dom.js';

export function checkoutDeps(context: ScreenContext): CheckoutDeps {
  return {
    auth: { store: context.store, now: () => Date.now(), random: () => globalThis.crypto.randomUUID().replace(/-/g, ''), credentials: zaloCredentials, send: sendPlain },
    send: sendReal,
    signIn,
    newKey: () => globalThis.crypto.randomUUID(),
  };
}

export function renderCart(screen: HTMLElement, context: ScreenContext): void {
  const body = h('div', { class: 'c-stack zf-body' });
  const destination = addressPicker();
  const deps = checkoutDeps(context);
  let pendingRef: string | undefined;
  screen.append(screenBar({ title: 'Giỏ hàng', onBack: context.back }), body);

  const draftOf = (cart: Cart, name: string, phone: string, note: string): Draft => {
    const place = destination.read();
    return {
      shopId: cart.shopId,
      lines: cart.lines.map((line) => ({ itemId: line.itemId, quantity: line.quantity, unitPriceVnd: line.priceVnd })),
      recipientName: name,
      recipientPhone: phone,
      addressText: place.text,
      lat: place.latitude,
      lng: place.longitude,
      note,
    };
  };

  const confirmView = (cart: Cart, draft: Draft, preview: Preview): void => {
    const fee = feeLine(preview);
    const total = totalLine(preview);
    const place = button({ label: 'Xác nhận đặt đơn', onClick: () => {
      pendingRef ??= globalThis.crypto.randomUUID();
      setBusy(place, true, 'Xác nhận đặt đơn', 'Đang gửi đơn…');
      void submitOrder(deps, draft, preview, pendingRef).then((result) => {
        setBusy(place, false, 'Xác nhận đặt đơn', 'Đang gửi đơn…');
        if (result.kind === 'placed') {
          pendingRef = undefined;
          clearCart(context.store);
          context.go(`#/order/${result.order.order_id}`);
          return;
        }
        if (result.kind === 'failed') {
          if (result.error.failure === 'rejected' || (result.error.failure === 'conflict' && result.error.code !== undefined)) {
            pendingRef = undefined;
          }
          toast(messageOf(result.error));
        }
      });
    } });
    body.replaceChildren(
      h('h2', { class: 'c-h2' }, 'Xác nhận đơn'),
      h('p', {}, cart.shopName),
      ...cart.lines.map((line) => h('p', { class: 'zf-total' }, `${line.quantity} × ${line.name}`, h('strong', {}, formatVnd(line.priceVnd * line.quantity)))),
      h('p', { class: 'zf-total' }, 'Tiền món', h('strong', {}, formatVnd(preview.itemsTotalVnd))),
      h('p', { class: 'zf-total' }, 'Phí ship', h('strong', {}, fee)),
      ...(total === undefined ? [] : [h('p', { class: 'zf-total' }, 'Tổng cộng', h('strong', {}, total))]),
      h('p', {}, `Giao tới: ${draft.addressText === '' ? 'vị trí đã chọn trên bản đồ' : draft.addressText}`),
      h('p', {}, `Người nhận: ${draft.recipientName} · ${draft.recipientPhone}`),
      banner({ kind: 'info', title: 'Thanh toán tiền mặt (COD)', text: 'Bạn trả tiền khi nhận hàng. Quán sẽ xác nhận đơn, và có thể báo lại phí ship nếu khác dự kiến.' }),
      place,
      button({ label: 'Sửa lại', kind: 'secondary', onClick: () => { pendingRef = undefined; draw(); } }),
    );
  };

  const draw = (): void => {
    const cart = loadCart(context.store);
    if (cart === undefined) {
      body.replaceChildren(emptyState({ icon: 'box', title: 'Giỏ hàng trống', action: { label: 'Xem quán', onClick: () => context.go('#/') } }));
      return;
    }
    const rows = cart.lines.map((line) => {
      const minus = button({ label: '−', kind: 'secondary', compact: true, onClick: () => { changeQuantity(context.store, line.itemId, -1); pendingRef = undefined; draw(); } });
      const plus = button({ label: '+', kind: 'secondary', compact: true, onClick: () => { changeQuantity(context.store, line.itemId, 1); pendingRef = undefined; draw(); } });
      return h('div', { class: 'zf-card zf-card--static' }, h('span', { class: 'zf-card__text' }, h('strong', {}, line.name), h('span', { class: 'c-item__sub' }, formatVnd(line.priceVnd))), minus, h('span', { class: 'zf-qty' }, String(line.quantity)), plus);
    });
    const input = (label: string, name: string, type = 'text'): { readonly element: HTMLElement; readonly value: () => string } => {
      const control = h('input', { class: 'c-input', name, type, autocomplete: 'off', maxlength: name === 'note' ? '500' : '80' }) as HTMLInputElement;
      return { element: h('label', { class: 'zf-field' }, label, control), value: () => control.value };
    };
    const name = input('Họ tên người nhận', 'name');
    const phone = input('Số điện thoại người nhận', 'phone', 'tel');
    const note = input('Ghi chú cho quán', 'note');
    const submit = button({ label: 'Đặt đơn (trả tiền mặt khi nhận)', onClick: () => {
      const place = destination.read();
      const digits = phone.value().replace(/[\s.-]/g, '');
      if (name.value().trim() === '') {
        toast('Hãy nhập họ tên người nhận.');
      } else if (!/^(\+84|0)\d{9,10}$/.test(digits)) {
        toast('Số điện thoại chưa đúng.');
      } else if (place.text.trim() === '' && place.latitude === undefined) {
        toast('Hãy nhập địa chỉ hoặc chọn trên bản đồ.');
      } else if (place.covered === false) {
        toast('Địa chỉ nằm ngoài khu vực phục vụ.');
      } else {
        const draft = draftOf(cart, name.value(), digits, note.value());
        setBusy(submit, true, 'Đặt đơn (trả tiền mặt khi nhận)', 'Đang kiểm tra…');
        void prepareOrder(deps, draft).then((result) => {
          setBusy(submit, false, 'Đặt đơn (trả tiền mặt khi nhận)', 'Đang kiểm tra…');
          if (result.kind === 'ready') {
            confirmView(cart, draft, result.preview);
          } else if (result.kind === 'failed') {
            toast(messageOf(result.error));
          } else {
            toast('Cần cho phép Zalo chia sẻ số điện thoại để đặt đơn.');
          }
        });
      }
    } });
    body.replaceChildren(
      h('h2', { class: 'c-h2' }, cart.shopName),
      ...rows,
      h('p', { class: 'zf-total' }, 'Tạm tính ', h('strong', {}, formatVnd(subtotalVnd(cart)))),
      name.element,
      phone.element,
      destination.element,
      note.element,
      h('p', { class: 'c-item__sub' }, 'Khi đặt đơn, bạn dùng số điện thoại Zalo của mình để đăng nhập và đồng ý với Điều khoản và Chính sách quyền riêng tư của 11Food.'),
      submit,
      button({ label: 'Xoá giỏ hàng', kind: 'danger-outline', onClick: () => { clearCart(context.store); pendingRef = undefined; draw(); } }),
    );
  };
  draw();
}
