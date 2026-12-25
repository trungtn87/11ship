import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cancelOrder, codeOf, decideFee, failureOf, feeQuestionOf, itemsTotalOf, listOrders, loginRequest, OrderError, placeOrder, previewOrder, readOrder } from '../../apps/zalo-food/src/orders-api.ts';

const draft = { shopId: 's1', lines: [{ itemId: 'i1', quantity: 2, unitPriceVnd: 45000 }, { itemId: 'i2', quantity: 1, unitPriceVnd: 10000 }], recipientName: ' Người nhận ', recipientPhone: ' 0912345678 ', addressText: ' 12 Phố Huế ', lat: 21.0, lng: 105.8, note: '  ít cay ' };
const quote = { status: 'PRICED', distance_m: 1800, fee_vnd: 10000, reason: null, policy_version: 1, snapshot: 'snap' };
const answering = (status, body) => {
  const seen = [];
  const send = async (request) => { seen.push(request); return { status, body }; };
  return { send, seen };
};

describe('zalo food orders api', () => {
  it('sums the lines for the expected items total', () => {
    assert.equal(itemsTotalOf(draft), 100000);
  });

  it('previews with the bearer token, no prices and a trimmed body', async () => {
    const { send, seen } = answering(200, { data: { fee: quote } });
    const preview = await previewOrder(send, 'tok', draft, 'key-1');
    assert.equal(preview.fee.fee_vnd, 10000);
    assert.equal(preview.itemsTotalVnd, 100000);
    assert.equal(seen[0].bearer, 'tok');
    assert.equal(seen[0].path, '/v1/customers/me/orders/preview');
    const body = JSON.parse(seen[0].body);
    assert.deepEqual(body.lines, [{ item_id: 'i1', quantity: 2 }, { item_id: 'i2', quantity: 1 }]);
    assert.equal(body.recipient_phone, '0912345678');
    assert.deepEqual(body.address, { address_text: '12 Phố Huế', lat: 21.0, lng: 105.8 });
    assert.equal(body.note, 'ít cay');
  });

  it('sends no pin when the customer only typed an address, and no empty note', async () => {
    const { send, seen } = answering(200, { data: { fee: quote } });
    await previewOrder(send, 'tok', { ...draft, lat: undefined, lng: undefined, note: ' ' }, 'k');
    const body = JSON.parse(seen[0].body);
    assert.deepEqual(body.address, { address_text: '12 Phố Huế' });
    assert.equal('note' in body, false);
  });

  it('places the order with the previewed quote, unit prices, the client ref as the idempotency key and COD only', async () => {
    const { send, seen } = answering(201, { data: { order_id: 'o1', display_code: 'A1', status: 'PENDING_CONFIRMATION' } });
    const order = await placeOrder(send, 'tok', draft, { itemsTotalVnd: 100000, fee: quote }, 'ref-1');
    assert.equal(order.order_id, 'o1');
    assert.equal(seen[0].idempotencyKey, 'ref-1');
    const body = JSON.parse(seen[0].body);
    assert.equal(body.client_ref, 'ref-1');
    assert.equal(body.items_total_vnd, 100000);
    assert.deepEqual(body.lines[0], { item_id: 'i1', quantity: 2, unit_price_vnd: 45000 });
    assert.deepEqual(body.expected_quote, quote);
    assert.equal('source' in body, false);
    assert.equal('payment' in body, false);
  });

  it('rejects an unusable preview answer', async () => {
    await assert.rejects(previewOrder(answering(200, { data: {} }).send, 't', draft, 'k'), (error) => error.failure === 'invalid');
    await assert.rejects(previewOrder(answering(200, { data: { fee: { status: 'X', snapshot: 's' } } }).send, 't', draft, 'k'), (error) => error.failure === 'invalid');
  });

  it('maps failures: signed out, ordering off, conflict, server, rejected', () => {
    const answer = (status, code) => ({ status, body: code === undefined ? {} : { error: { code } } });
    assert.equal(failureOf(answer(401, 'SESSION_INVALID')).failure, 'signed-out');
    assert.equal(failureOf(answer(403, 'ZALO_ORDERING_DISABLED')).failure, 'ordering-off');
    assert.equal(failureOf(answer(409, 'ORDER_CART_CHANGED')).failure, 'conflict');
    assert.equal(failureOf(answer(429, undefined)).failure, 'conflict');
    assert.equal(failureOf(answer(503, undefined)).failure, 'unavailable');
    const rejected = failureOf(answer(400, 'VALIDATION_FAILED'));
    assert.equal(rejected.failure, 'rejected');
    assert.equal(rejected.code, 'VALIDATION_FAILED');
    assert.equal(codeOf(undefined), undefined);
  });

  it('throws the mapped error when placing fails', async () => {
    await assert.rejects(placeOrder(answering(409, { error: { code: 'ORDER_SHOP_NOT_OPEN' } }).send, 't', draft, { itemsTotalVnd: 1, fee: quote }, 'r'), (error) => error instanceof OrderError && error.failure === 'conflict' && error.code === 'ORDER_SHOP_NOT_OPEN');
  });

  it('lists orders from the orders key, reads one and cancels with the version', async () => {
    const list = answering(200, { data: { orders: [{ order_id: 'o1' }] } });
    assert.equal((await listOrders(list.send, 't', 'processing')).length, 1);
    assert.match(list.seen[0].path, /scope=processing/);
    await assert.rejects(listOrders(answering(200, { data: { nothing: [] } }).send, 't', 'history'), (error) => error.failure === 'invalid');
    assert.equal((await readOrder(answering(200, { data: { order_id: 'o1' } }).send, 't', 'o1')).order_id, 'o1');
    const cancel = answering(200, { data: { order_id: 'o1', status: 'CANCELLED' } });
    await cancelOrder(cancel.send, 't', 'o1', 3, 'k');
    assert.deepEqual(JSON.parse(cancel.seen[0].body), { expected_version: 3 });
    assert.equal(cancel.seen[0].path, '/v1/customers/me/orders/o1/cancel');
  });

  it('answers a fee proposal with the delivery version, id and the offered fee', async () => {
    const question = { deliveryId: 'd1', deliveryVersion: 4, offeredVnd: 15000, currentVnd: 12000, canDecline: true, expiresAt: 'x' };
    const accept = answering(200, { data: { order_id: 'o1' } });
    await decideFee(accept.send, 't', 'o1', question, true, 'k');
    assert.deepEqual(JSON.parse(accept.seen[0].body), { decision: 'ACCEPT', expected_version: 4, expected_delivery_id: 'd1', expected_fee_vnd: 15000 });
    const reject = answering(200, { data: { order_id: 'o1' } });
    await decideFee(reject.send, 't', 'o1', question, false, 'k');
    assert.equal(JSON.parse(reject.seen[0].body).decision, 'REJECT');
    assert.equal(reject.seen[0].path, '/v1/customers/me/orders/o1/delivery/fee');
  });

  it('reads the fee question only when the delivery carries a complete one', () => {
    const base = { order_id: 'o1' };
    assert.equal(feeQuestionOf({ ...base, delivery: null }), undefined);
    assert.equal(feeQuestionOf({ ...base, delivery: { delivery_id: 'd', version: 1, fee_decision: null } }), undefined);
    assert.equal(feeQuestionOf({ ...base, delivery: { delivery_id: 'd', version: 1, fee_decision: { offered_vnd: null, current_vnd: 1, can_decline: true, expires_at: 'x' } } }), undefined);
    assert.deepEqual(feeQuestionOf({ ...base, delivery: { delivery_id: 'd', version: 2, fee_decision: { offered_vnd: 15000, current_vnd: 12000, can_decline: false, expires_at: 'x' } } }), { deliveryId: 'd', deliveryVersion: 2, offeredVnd: 15000, currentVnd: 12000, canDecline: false, expiresAt: 'x' });
  });

  it('never opens a chat, edit, reorder or cart endpoint', async () => {
    const paths = [];
    const send = async (request) => { paths.push(request.path); return { status: 200, body: { data: { fee: quote, orders: [], order_id: 'o' } } }; };
    await previewOrder(send, 't', draft, 'k');
    await placeOrder(send, 't', draft, { itemsTotalVnd: 1, fee: quote }, 'r');
    await listOrders(send, 't', 'processing');
    await readOrder(send, 't', 'o');
    await cancelOrder(send, 't', 'o', 1, 'k');
    await decideFee(send, 't', 'o', { deliveryId: 'd', deliveryVersion: 1, offeredVnd: 1, currentVnd: null, canDecline: true, expiresAt: 'x' }, true, 'k');
    for (const path of paths) {
      assert.doesNotMatch(path, /chat|edit|reorder|cart|address-change/);
    }
  });

  it('posts the login without a token and maps a refusal', async () => {
    const ok = answering(200, { data: { access_token: 'a' } });
    assert.deepEqual(await loginRequest(ok.send, { access_token: 'x' }), { data: { access_token: 'a' } });
    assert.equal(ok.seen[0].path, '/v1/zalo/auth/login');
    await assert.rejects(loginRequest(answering(403, { error: { code: 'ZALO_ORDERING_DISABLED' } }).send, {}), (error) => error.failure === 'ordering-off');
  });
});
