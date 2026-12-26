export type OrderFailure = 'network' | 'timeout' | 'signed-out' | 'ordering-off' | 'conflict' | 'rejected' | 'unavailable' | 'invalid';

export class OrderError extends Error {
  readonly failure: OrderFailure;
  readonly code: string | undefined;

  constructor(failure: OrderFailure, code: string | undefined) {
    super(failure);
    this.failure = failure;
    this.code = code;
  }
}

export interface Quote {
  readonly status: 'PRICED' | 'UNAVAILABLE';
  readonly distance_m: number | null;
  readonly fee_vnd: number | null;
  readonly reason: string | null;
  readonly policy_version: number | null;
  readonly snapshot: string;
}

export interface Preview {
  readonly itemsTotalVnd: number;
  readonly fee: Quote;
}

export interface OrderItem {
  readonly name: string;
  readonly quantity: number;
  readonly unit_price_vnd: number;
  readonly line_total_vnd: number;
  readonly removed: boolean;
}

export interface OrderSummary {
  readonly order_id: string;
  readonly display_code: string;
  readonly status: string;
  readonly display_status: string;
  readonly version: number;
  readonly shop_name: string;
  readonly items_total_vnd: number;
  readonly created_at: string;
}

export interface OrderView {
  readonly order_id: string;
  readonly display_code: string;
  readonly status: string;
  readonly display_status: string;
  readonly version: number;
  readonly shop: { readonly shop_id: string; readonly name: string; readonly phone: string | null; readonly address_text: string };
  readonly recipient: { readonly name: string; readonly phone: string; readonly address_text: string };
  readonly note: string | null;
  readonly items: readonly OrderItem[];
  readonly money: { readonly items_total_vnd: number; readonly paid_vnd?: number; readonly fee: { readonly payer: string; readonly fee_vnd: number | null; readonly status: string }; readonly expected_total_vnd?: number | null };
  readonly can: { readonly cancel: boolean };
  readonly delivery: { readonly delivery_id?: string; readonly version?: number; readonly fee_decision?: { readonly offered_vnd: number | null; readonly current_vnd: number | null; readonly can_decline: boolean; readonly expires_at: string } | null } | null;
  readonly created_at: string;
}

export interface FeeQuestion {
  readonly deliveryId: string;
  readonly deliveryVersion: number;
  readonly offeredVnd: number;
  readonly currentVnd: number | null;
  readonly canDecline: boolean;
  readonly expiresAt: string;
}

export function feeQuestionOf(order: OrderView): FeeQuestion | undefined {
  const delivery = order.delivery;
  const question = delivery?.fee_decision;
  if (delivery === null || delivery === undefined || question === null || question === undefined || typeof delivery.delivery_id !== 'string' || typeof delivery.version !== 'number' || typeof question.offered_vnd !== 'number') {
    return undefined;
  }
  return { deliveryId: delivery.delivery_id, deliveryVersion: delivery.version, offeredVnd: question.offered_vnd, currentVnd: question.current_vnd, canDecline: question.can_decline, expiresAt: question.expires_at };
}

export interface DraftLine {
  readonly itemId: string;
  readonly quantity: number;
  readonly unitPriceVnd: number;
}

export interface Draft {
  readonly shopId: string;
  readonly lines: readonly DraftLine[];
  readonly recipientName: string;
  readonly recipientPhone: string;
  readonly addressText: string;
  readonly lat: number | undefined;
  readonly lng: number | undefined;
  readonly note: string;
}

export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export type Sender = (request: { readonly method: 'GET' | 'POST'; readonly path: string; readonly bearer?: string; readonly body?: string; readonly idempotencyKey?: string }) => Promise<Answer>;

export function codeOf(body: unknown): string | undefined {
  const code = (body as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === 'string' ? code : undefined;
}

export function failureOf(answer: Answer): OrderError {
  const code = codeOf(answer.body);
  if (answer.status === 401) {
    return new OrderError('signed-out', code);
  }
  if (code === 'ZALO_ORDERING_DISABLED') {
    return new OrderError('ordering-off', code);
  }
  if (answer.status === 409 || answer.status === 429) {
    return new OrderError('conflict', code);
  }
  if (answer.status >= 500) {
    return new OrderError('unavailable', code);
  }
  return new OrderError('rejected', code);
}

function dataOf(answer: Answer, ok: readonly number[]): Record<string, unknown> {
  if (!ok.includes(answer.status)) {
    throw failureOf(answer);
  }
  const data = (answer.body as { data?: unknown } | undefined)?.data;
  if (typeof data !== 'object' || data === null) {
    throw new OrderError('invalid', undefined);
  }
  return data as Record<string, unknown>;
}

function checkoutBody(draft: Draft): Record<string, unknown> {
  const hasPin = draft.lat !== undefined && draft.lng !== undefined;
  const note = draft.note.trim();
  return {
    shop_id: draft.shopId,
    lines: draft.lines.map((line) => ({ item_id: line.itemId, quantity: line.quantity })),
    recipient_name: draft.recipientName.trim().slice(0, 80),
    recipient_phone: draft.recipientPhone.trim(),
    address: { address_text: draft.addressText.trim().slice(0, 300), ...(hasPin ? { lat: draft.lat, lng: draft.lng } : {}) },
    ...(note === '' ? {} : { note: note.slice(0, 500) }),
  };
}

export function itemsTotalOf(draft: Draft): number {
  return draft.lines.reduce((sum, line) => sum + line.unitPriceVnd * line.quantity, 0);
}

export async function previewOrder(send: Sender, token: string, draft: Draft, key: string): Promise<Preview> {
  const data = dataOf(await send({ method: 'POST', path: '/v1/customers/me/orders/preview', bearer: token, idempotencyKey: key, body: JSON.stringify(checkoutBody(draft)) }), [200]);
  const fee = data.fee as Quote | undefined;
  if (fee === undefined || (fee.status !== 'PRICED' && fee.status !== 'UNAVAILABLE') || typeof fee.snapshot !== 'string') {
    throw new OrderError('invalid', undefined);
  }
  return { itemsTotalVnd: typeof data.items_total_vnd === 'number' ? data.items_total_vnd : itemsTotalOf(draft), fee };
}

export async function placeOrder(send: Sender, token: string, draft: Draft, preview: Preview, clientRef: string): Promise<OrderView> {
  const body = {
    ...checkoutBody(draft),
    client_ref: clientRef,
    lines: draft.lines.map((line) => ({ item_id: line.itemId, quantity: line.quantity, unit_price_vnd: line.unitPriceVnd })),
    items_total_vnd: itemsTotalOf(draft),
    expected_quote: {
      status: preview.fee.status,
      distance_m: preview.fee.distance_m,
      fee_vnd: preview.fee.fee_vnd,
      reason: preview.fee.reason,
      policy_version: preview.fee.policy_version,
      snapshot: preview.fee.snapshot,
    },
  };
  const data = dataOf(await send({ method: 'POST', path: '/v1/customers/me/orders', bearer: token, idempotencyKey: clientRef, body: JSON.stringify(body) }), [200, 201]);
  if (typeof data.order_id !== 'string' || data.order_id.trim() === '') {
    throw new OrderError('invalid', 'PLACE_RESPONSE_INVALID');
  }
  return data as unknown as OrderView;
}

export async function listOrders(send: Sender, token: string, scope: 'processing' | 'history'): Promise<readonly OrderSummary[]> {
  const data = dataOf(await send({ method: 'GET', path: `/v1/customers/me/orders?scope=${scope}&limit=20`, bearer: token }), [200]);
  const items = (data.orders ?? data.items) as unknown;
  if (!Array.isArray(items)) {
    throw new OrderError('invalid', undefined);
  }
  return items as OrderSummary[];
}

export async function readOrder(send: Sender, token: string, orderId: string): Promise<OrderView> {
  return dataOf(await send({ method: 'GET', path: `/v1/customers/me/orders/${encodeURIComponent(orderId)}`, bearer: token }), [200]) as unknown as OrderView;
}

export async function cancelOrder(send: Sender, token: string, orderId: string, version: number, key: string): Promise<OrderView> {
  return dataOf(await send({ method: 'POST', path: `/v1/customers/me/orders/${encodeURIComponent(orderId)}/cancel`, bearer: token, idempotencyKey: key, body: JSON.stringify({ expected_version: version }) }), [200]) as unknown as OrderView;
}

export async function decideFee(send: Sender, token: string, orderId: string, question: FeeQuestion, accept: boolean, key: string): Promise<OrderView> {
  const body = { decision: accept ? 'ACCEPT' : 'REJECT', expected_version: question.deliveryVersion, expected_delivery_id: question.deliveryId, expected_fee_vnd: question.offeredVnd };
  return dataOf(await send({ method: 'POST', path: `/v1/customers/me/orders/${encodeURIComponent(orderId)}/delivery/fee`, bearer: token, idempotencyKey: key, body: JSON.stringify(body) }), [200]) as unknown as OrderView;
}

export async function loginRequest(send: (request: { readonly method: 'POST'; readonly path: string; readonly body: string }) => Promise<Answer>, body: Record<string, unknown>): Promise<unknown> {
  const answer = await send({ method: 'POST', path: '/v1/zalo/auth/login', body: JSON.stringify(body) });
  if (answer.status !== 200) {
    throw failureOf(answer);
  }
  return answer.body;
}
