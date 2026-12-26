import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { feeLine, messageOf, needsLinkPassword, prepareOrder, submitOrder, totalLine } from '../../apps/zalo-food/src/checkout.ts';
import { OrderError } from '../../apps/zalo-food/src/orders-api.ts';

const memory = () => {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
};
const draft = { shopId: 's1', lines: [{ itemId: 'i1', quantity: 2, unitPriceVnd: 45000 }], recipientName: 'An', recipientPhone: '0912345678', addressText: '12 Phố Huế', lat: 21, lng: 105.8, note: '' };
const quote = { status: 'PRICED', distance_m: 1000, fee_vnd: 10000, reason: null, policy_version: 1, snapshot: 's' };

function build({ signIns, answers }) {
  const calls = { signIn: 0, sent: [] };
  const store = memory();
  const deps = {
    auth: { store },
    signIn: async () => { const next = signIns[Math.min(calls.signIn, signIns.length - 1)]; calls.signIn += 1; return next; },
    send: async (request) => { calls.sent.push(request); const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer; },
    newKey: () => 'key',
  };
  return { deps, calls, store };
}
const ok = (token) => ({ kind: 'ok', session: { token, expiresAtMs: 9e12 } });

describe('zalo food checkout', () => {
  it('signs in, previews and then places with the chosen client ref', async () => {
    const { deps, calls } = build({ signIns: [ok('t1')], answers: [{ status: 200, body: { data: { fee: quote } } }, { status: 201, body: { data: { order_id: 'o1' } } }] });
    const prepared = await prepareOrder(deps, draft);
    assert.equal(prepared.kind, 'ready');
    const placed = await submitOrder(deps, draft, prepared.preview, 'ref-1');
    assert.equal(placed.kind, 'placed');
    assert.equal(placed.order.order_id, 'o1');
    assert.equal(calls.sent[1].idempotencyKey, 'ref-1');
    assert.equal(calls.sent[1].bearer, 't1');
  });

  it('stops quietly when the customer declines the permission', async () => {
    const { deps, calls } = build({ signIns: [{ kind: 'declined' }], answers: [] });
    assert.equal((await prepareOrder(deps, draft)).kind, 'declined');
    assert.equal(calls.sent.length, 0);
  });

  it('retries once with a fresh sign in when the session was revoked', async () => {
    const { deps, calls } = build({ signIns: [ok('old'), ok('new')], answers: [{ status: 401, body: { error: { code: 'SESSION_INVALID' } } }, { status: 200, body: { data: { fee: quote } } }] });
    const prepared = await prepareOrder(deps, draft);
    assert.equal(prepared.kind, 'ready');
    assert.equal(prepared.token, 'new');
    assert.equal(calls.signIn, 2);
  });

  it('gives up after a second signed-out answer', async () => {
    const out = { status: 401, body: {} };
    const { deps } = build({ signIns: [ok('a'), ok('b')], answers: [out, out] });
    const prepared = await prepareOrder(deps, draft);
    assert.equal(prepared.kind, 'failed');
    assert.equal(prepared.error.failure, 'signed-out');
  });

  it('reports the switch being off from the sign in or from the order', async () => {
    const off = build({ signIns: [{ kind: 'failed', error: new OrderError('ordering-off', 'ZALO_ORDERING_DISABLED') }], answers: [] });
    assert.equal((await prepareOrder(off.deps, draft)).error.failure, 'ordering-off');
    const mid = build({ signIns: [ok('t')], answers: [{ status: 403, body: { error: { code: 'ZALO_ORDERING_DISABLED' } } }] });
    assert.equal((await submitOrder(mid.deps, draft, { itemsTotalVnd: 1, fee: quote }, 'r')).error.failure, 'ordering-off');
  });

  it('turns a dropped network into a failure and keeps the same ref for the retry', async () => {
    const { deps, calls } = build({ signIns: [ok('t')], answers: [new OrderError('network', undefined), { status: 200, body: { data: { order_id: 'o9' } } }] });
    assert.equal((await submitOrder(deps, draft, { itemsTotalVnd: 1, fee: quote }, 'same')).kind, 'failed');
    assert.equal((await submitOrder(deps, draft, { itemsTotalVnd: 1, fee: quote }, 'same')).kind, 'placed');
    assert.equal(calls.sent[0].idempotencyKey, calls.sent[1].idempotencyKey);
  });

  it('writes plain Vietnamese messages for known codes and kinds', () => {
    assert.match(messageOf(new OrderError('conflict', 'ORDER_SHOP_NOT_OPEN')), /không nhận đơn/);
    assert.match(messageOf(new OrderError('ordering-off', undefined)), /tạm đóng/);
    assert.match(messageOf(new OrderError('timeout', undefined)), /mạng/);
    assert.match(messageOf(new OrderError('rejected', 'X')), /Không đặt được/);
  });

  it('shows the fee and the total only when the fee is priced', () => {
    assert.equal(feeLine({ itemsTotalVnd: 90000, fee: quote }), '10.000đ');
    assert.equal(totalLine({ itemsTotalVnd: 90000, fee: quote }), '100.000đ');
    const open = { itemsTotalVnd: 90000, fee: { ...quote, status: 'UNAVAILABLE', fee_vnd: null } };
    assert.match(feeLine(open), /báo phí ship/);
    assert.equal(totalLine(open), undefined);
  });
});

describe('zalo food sign-in messages', () => {
  it('says something understandable for an expired or refused phone token, a Zalo outage, and a needed password', () => {
    assert.match(messageOf(new OrderError('signed-out', 'ZALO_TOKEN_INVALID')), /số điện thoại/);
    assert.match(messageOf(new OrderError('unavailable', 'ZALO_UNAVAILABLE')), /Zalo đang bận/);
    assert.match(messageOf(new OrderError('conflict', 'ZALO_LINK_PASSWORD_REQUIRED')), /mật khẩu/);
    assert.match(messageOf(new OrderError('conflict', 'LOGIN_RATE_LIMITED')), /quá nhiều/);
  });
  it('asks for the password only for the link-password and wrong-password answers', () => {
    assert.equal(needsLinkPassword(new OrderError('conflict', 'ZALO_LINK_PASSWORD_REQUIRED')), true);
    assert.equal(needsLinkPassword(new OrderError('signed-out', 'INVALID_CREDENTIALS')), true);
    assert.equal(needsLinkPassword(new OrderError('signed-out', 'ZALO_TOKEN_INVALID')), false);
    assert.equal(needsLinkPassword(new OrderError('network', undefined)), false);
  });
});
