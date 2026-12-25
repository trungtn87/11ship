import type { Draft, OrderView, Preview, Sender } from './orders-api.js';
import { OrderError, placeOrder, previewOrder } from './orders-api.js';
import type { AuthDeps, SignIn } from './auth.js';
import { clearSession } from './session.js';

export interface CheckoutDeps {
  readonly auth: AuthDeps;
  readonly send: Sender;
  readonly signIn: (deps: AuthDeps, fullName: string | undefined) => Promise<SignIn>;
  readonly newKey: () => string;
}

export type Prepared =
  | { readonly kind: 'ready'; readonly token: string; readonly preview: Preview }
  | { readonly kind: 'declined' }
  | { readonly kind: 'failed'; readonly error: OrderError };

export type Placed = { readonly kind: 'placed'; readonly order: OrderView } | { readonly kind: 'declined' } | { readonly kind: 'failed'; readonly error: OrderError };

async function withSession<T>(deps: CheckoutDeps, fullName: string, run: (token: string) => Promise<T>): Promise<T | { readonly kind: 'declined' } | { readonly kind: 'failed'; readonly error: OrderError }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const session = await deps.signIn(deps.auth, fullName);
    if (session.kind === 'declined') {
      return { kind: 'declined' };
    }
    if (session.kind === 'failed') {
      return { kind: 'failed', error: session.error };
    }
    try {
      return await run(session.session.token);
    } catch (error) {
      const failure = error instanceof OrderError ? error : new OrderError('network', undefined);
      if (failure.failure === 'signed-out' && attempt === 0) {
        clearSession(deps.auth.store);
        continue;
      }
      return { kind: 'failed', error: failure };
    }
  }
  return { kind: 'failed', error: new OrderError('signed-out', undefined) };
}

export async function prepareOrder(deps: CheckoutDeps, draft: Draft): Promise<Prepared> {
  const result = await withSession(deps, draft.recipientName, async (token) => ({ kind: 'ready' as const, token, preview: await previewOrder(deps.send, token, draft, deps.newKey()) }));
  return result as Prepared;
}

export async function submitOrder(deps: CheckoutDeps, draft: Draft, preview: Preview, clientRef: string): Promise<Placed> {
  const result = await withSession(deps, draft.recipientName, async (token) => ({ kind: 'placed' as const, order: await placeOrder(deps.send, token, draft, preview, clientRef) }));
  return result as Placed;
}

const MESSAGES: Readonly<Record<string, string>> = {
  ORDER_SHOP_NOT_OPEN: 'Quán đang không nhận đơn. Bạn thử lại khi quán mở cửa nhé.',
  ORDER_CART_CHANGED: 'Món hoặc giá đã thay đổi. Hãy mở lại quán và chọn món lại.',
  ORDER_ADDRESS_INVALID: 'Địa chỉ giao hàng chưa dùng được. Hãy chọn lại trên bản đồ.',
  ORDER_OPEN_LIMIT_REACHED: 'Bạn đang có quá nhiều đơn chưa xong. Hãy chờ các đơn đó hoàn tất.',
  ORDER_SCHEDULE_INVALID: 'Thời gian giao chưa hợp lệ.',
};

export function messageOf(error: OrderError): string {
  if (error.code !== undefined && MESSAGES[error.code] !== undefined) {
    return MESSAGES[error.code] as string;
  }
  switch (error.failure) {
    case 'ordering-off':
      return 'Đặt món qua Zalo đang tạm đóng. Bạn vui lòng thử lại sau.';
    case 'signed-out':
      return 'Phiên đăng nhập đã hết. Hãy thử lại.';
    case 'network':
    case 'timeout':
      return 'Không kết nối được. Kiểm tra mạng rồi thử lại.';
    case 'conflict':
      return 'Thông tin đã thay đổi hoặc đang xử lý. Hãy thử lại sau ít giây.';
    case 'unavailable':
      return 'Hệ thống đang bận. Hãy thử lại sau.';
    default:
      return 'Không đặt được đơn. Hãy kiểm tra thông tin rồi thử lại.';
  }
}

export function feeLine(preview: Preview): string {
  return preview.fee.status === 'PRICED' && preview.fee.fee_vnd !== null ? `${preview.fee.fee_vnd.toLocaleString('vi-VN')}đ` : 'Quán sẽ báo phí ship sau khi nhận đơn';
}

export function totalLine(preview: Preview): string | undefined {
  return preview.fee.status === 'PRICED' && preview.fee.fee_vnd !== null ? `${(preview.itemsTotalVnd + preview.fee.fee_vnd).toLocaleString('vi-VN')}đ` : undefined;
}
