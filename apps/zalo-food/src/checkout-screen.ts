import { addressPicker } from './address.js';
import { signIn } from './auth.js';
import { changeQuantity, clearCart, formatVnd, loadCart, subtotalVnd } from './cart.js';
import type { Cart } from './cart.js';
import { feeLine, messageOf, needsLinkPassword, prepareOrder, submitOrder, totalLine } from './checkout.js';
import { OrderError } from './orders-api.js';
import { clearPendingRef, clearPendingRefIf, keepsPendingRef, pendingRefFor } from './pending-order.js';
import type { CheckoutDeps } from './checkout.js';
import type { Draft, Preview } from './orders-api.js';
import { sendPlain, sendReal } from './orders-transport.js';
import { screenBar } from './screens.js';
import type { ScreenContext } from './screens.js';
import { zaloCredentials } from './zalo.js';
import { banner, button, emptyState, passwordField, setBusy, toast } from '../../client-shared/src/components.js';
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
  let linkPassword: string | undefined;
  const base = checkoutDeps(context);
  const deps: CheckoutDeps = { ...base, auth: { ...base.auth, linkPassword: () => linkPassword } };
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

  const failedWith = (error: OrderError, retry: () => void): void => {
    linkPassword = undefined;
    if (!needsLinkPassword(error)) {
      toast(messageOf(error));
      return;
    }
    const field = passwordField({ id: 'zalo-link-password', label: 'Mật khẩu tài khoản 11Food', autocomplete: 'current-password', maxLength: 128 });
    const go = button({ label: 'Liên kết và tiếp tục', onClick: () => {
      if (field.input.value === '') {
        field.setError('Hãy nhập mật khẩu.');
        return;
      }
      linkPassword = field.input.value;
      retry();
    } });
    if (error.code === 'INVALID_CREDENTIALS') {
      field.setError(messageOf(error));
    }
    body.replaceChildren(
      h('h2', { class: 'c-h2' }, 'Liên kết tài khoản'),
      banner({ kind: 'info', title: 'Số điện thoại này đã có tài khoản', text: messageOf(new OrderError('conflict', 'ZALO_LINK_PASSWORD_REQUIRED')) }),
      field.root,
      go,
      button({ label: 'Quay lại', kind: 'secondary', onClick: () => { linkPassword = undefined; draw(); } }),
    );
  };

  const confirmView = (cart: Cart, draft: Draft, preview: Preview): void => {
    const fee = feeLine(preview);
    const total = totalLine(preview);
    const back = button({ label: 'Sửa lại', kind: 'secondary', onClick: () => { draw(); } });
    const place = button({ label: 'Xác nhận đặt đơn', onClick: () => {
      const pendingRef = pendingRefFor(context.store, JSON.stringify(draft), deps.auth.now(), () => globalThis.crypto.randomUUID());
      setBusy(place, true, 'Xác nhận đặt đơn', 'Đang gửi đơn…');
      back.disabled = true;
      void submitOrder(deps, draft, preview, pendingRef).then((result) => {
        setBusy(place, false, 'Xác nhận đặt đơn', 'Đang gửi đơn…');
        back.disabled = false;
        if (result.kind === 'placed') {
          const sameCart = loadCart(context.store);
          if (clearPendingRefIf(context.store, pendingRef) && sameCart !== undefined && sameCart.shopId === draft.shopId && JSON.stringify(sameCart.lines.map((line) => [line.itemId, line.quantity])) === JSON.stringify(draft.lines.map((line) => [line.itemId, line.quantity]))) {
            clearCart(context.store);
          }
          context.go(`#/order/${result.order.order_id}`);
          return;
        }
        if (result.kind === 'failed') {
          if (!keepsPendingRef(result.error.failure, result.error.code)) {
            clearPendingRefIf(context.store, pendingRef);
          }
          failedWith(result.error, () => place.click());
        } else {
          linkPassword = undefined;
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
      back,
    );
  };

  const draw = (): void => {
    const cart = loadCart(context.store);
    if (cart === undefined) {
      body.replaceChildren(emptyState({ icon: 'box', title: 'Giỏ hàng trống', action: { label: 'Xem quán', onClick: () => context.go('#/') } }));
      return;
    }
    const rows = cart.lines.map((line) => {
      const minus = button({ label: '−', kind: 'secondary', compact: true, onClick: () => { changeQuantity(context.store, line.itemId, -1); clearPendingRef(context.store); draw(); } });
      const plus = button({ label: '+', kind: 'secondary', compact: true, onClick: () => { changeQuantity(context.store, line.itemId, 1); clearPendingRef(context.store); draw(); } });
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
            linkPassword = undefined;
            confirmView(cart, draft, result.preview);
          } else if (result.kind === 'failed') {
            failedWith(result.error, () => submit.click());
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
      button({ label: 'Xoá giỏ hàng', kind: 'danger-outline', onClick: () => { clearCart(context.store); clearPendingRef(context.store); draw(); } }),
    );
  };
  draw();
}
