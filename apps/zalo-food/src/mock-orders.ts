import type { Answer } from './orders-api.js';

interface MockOrder {
  readonly id: string;
  readonly code: string;
  readonly shopId: string;
  readonly createdMs: number;
  readonly lines: readonly { item_id: string; quantity: number; unit_price_vnd: number }[];
  readonly itemsTotal: number;
  readonly fee: number | null;
  readonly recipient: { name: string; phone: string; address_text: string };
  cancelled: boolean;
  feeAnswer: 'ACCEPT' | 'REJECT' | undefined;
  version: number;
}

const orders: MockOrder[] = [];
let sequence = 0;

const ok = (data: unknown, status = 200): Answer => ({ status, body: { data } });
const fail = (status: number, code: string): Answer => ({ status, body: { error: { code } } });

function statusOf(order: MockOrder, nowMs: number): { status: string; display: string } {
  if (order.cancelled) return { status: 'CANCELLED', display: 'Đã huỷ' };
  const age = nowMs - order.createdMs;
  if (age < 10_000) return { status: 'PENDING_CONFIRMATION', display: 'Chờ quán xác nhận' };
  if (age < 25_000) return { status: 'PREPARING', display: 'Quán đang chuẩn bị' };
  return { status: 'PREPARING', display: 'Đang giao' };
}

function asking(order: MockOrder, nowMs: number): boolean {
  return !order.cancelled && order.feeAnswer === undefined && nowMs - order.createdMs >= 10_000 && nowMs - order.createdMs < 25_000;
}

function viewOf(order: MockOrder, nowMs: number): Record<string, unknown> {
  const state = statusOf(order, nowMs);
  return {
    order_id: order.id,
    source: 'ZALO',
    code: order.code,
    display_code: order.code,
    status: state.status,
    display_status: state.display,
    version: order.version,
    shop: { shop_id: order.shopId, name: 'Quán thử 1', phone: '0900000000', address_text: '1 Đường thử, khu thử nghiệm' },
    recipient: order.recipient,
    note: null,
    items: order.lines.map((line) => ({ name: `Món ${line.item_id.slice(-3)}`, quantity: line.quantity, unit_price_vnd: line.unit_price_vnd, line_total_vnd: line.quantity * line.unit_price_vnd, removed: false })),
    money: { items_total_vnd: order.itemsTotal, fee: { payer: 'CUSTOMER', fee_vnd: order.fee, status: order.fee === null ? 'UNKNOWN' : 'PRICED' } },
    can: { cancel: !order.cancelled && state.status === 'PENDING_CONFIRMATION' },
    delivery: asking(order, nowMs) ? { delivery_id: `d-${order.id}`, version: 1, fee_decision: { offered_vnd: 15_000, current_vnd: 12_000, can_decline: true, expires_at: new Date(nowMs + 600_000).toISOString() } } : null,
    created_at: new Date(order.createdMs).toISOString(),
  };
}

export function mockOrdersAnswer(request: { readonly method: string; readonly path: string; readonly body?: string }, nowMs: number): Answer {
  const url = new URL(request.path, 'http://local');
  const body = request.body === undefined ? {} : (JSON.parse(request.body) as Record<string, unknown>);
  if (url.pathname === '/v1/zalo/auth/login') {
    return ok({ access_token: 'mock-token', expires_at: new Date(nowMs + 30 * 86_400_000).toISOString(), account: 'CREATED' });
  }
  if (url.pathname === '/v1/customers/me/orders/preview') {
    return ok({ fee: { status: 'PRICED', distance_m: 1800, fee_vnd: 12_000, reason: null, policy_version: 1, snapshot: 'mock' } });
  }
  if (url.pathname === '/v1/customers/me/orders' && request.method === 'POST') {
    const lines = body.lines as MockOrder['lines'];
    const recipient = { name: String(body.recipient_name), phone: String(body.recipient_phone), address_text: String((body.address as { address_text: string }).address_text) };
    const clientRef = String(body.client_ref);
    const existing = orders.find((order) => order.id === clientRef);
    const order: MockOrder = existing ?? { id: clientRef, code: `Z${String((sequence += 1)).padStart(3, '0')}`, shopId: String(body.shop_id), createdMs: nowMs, lines, itemsTotal: Number(body.items_total_vnd), fee: 12_000, recipient, cancelled: false, feeAnswer: undefined, version: 1 };
    if (existing === undefined) orders.unshift(order);
    return ok(viewOf(order, nowMs), 201);
  }
  if (url.pathname === '/v1/customers/me/orders' && request.method === 'GET') {
    return ok({ orders: orders.map((order) => ({ ...viewOf(order, nowMs), shop_name: 'Quán thử 1', items_total_vnd: order.itemsTotal })), limit: 20, offset: 0 });
  }
  const match = /^\/v1\/customers\/me\/orders\/([^/]+)(\/cancel|\/delivery\/fee)?$/.exec(url.pathname);
  const order = match === null ? undefined : orders.find((entry) => entry.id === decodeURIComponent(match[1] as string));
  if (match === null || order === undefined) {
    return fail(404, 'ORDER_NOT_FOUND');
  }
  if (match[2] === '/cancel') {
    if (statusOf(order, nowMs).status !== 'PENDING_CONFIRMATION') return fail(409, 'ORDER_VERSION_CONFLICT');
    order.cancelled = true;
    order.version += 1;
  }
  if (match[2] === '/delivery/fee') {
    if (!asking(order, nowMs)) return fail(409, 'ORDER_VERSION_CONFLICT');
    order.feeAnswer = body.decision === 'ACCEPT' ? 'ACCEPT' : 'REJECT';
    if (order.feeAnswer === 'REJECT') order.cancelled = true;
    order.version += 1;
  }
  return ok(viewOf(order, nowMs));
}
