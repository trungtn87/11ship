import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearPendingRef, clearPendingRefIf, contentHash, keepsPendingRef, pendingRefFor, PENDING_MAX_AGE_MS } from '../../apps/zalo-food/src/pending-order.ts';

const memory = () => {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
};

describe('the order reference survives leaving the screen', () => {
  it('the same order content gets the same reference after a reload, so a lost answer cannot become a second order', () => {
    const store = memory();
    let n = 0;
    const first = pendingRefFor(store, 'order-A', 1000, () => `ref-${(n += 1)}`);
    const again = pendingRefFor(store, 'order-A', 2000, () => `ref-${(n += 1)}`);
    assert.equal(again, first);
    assert.equal(n, 1);
  });

  it('other content, a cleared reference or an old one gets a fresh reference', () => {
    const store = memory();
    let n = 0;
    const next = () => `ref-${(n += 1)}`;
    const first = pendingRefFor(store, 'order-A', 1000, next);
    assert.notEqual(pendingRefFor(store, 'order-B', 1500, next), first);
    const b = pendingRefFor(store, 'order-B', 1600, next);
    clearPendingRef(store);
    assert.notEqual(pendingRefFor(store, 'order-B', 1700, next), b);
    const c = pendingRefFor(store, 'order-B', 1800, next);
    assert.notEqual(pendingRefFor(store, 'order-B', 1800 + PENDING_MAX_AGE_MS, next), c);
  });

  it('damaged or unwritable storage never blocks ordering', () => {
    const broken = { getItem: () => '{bad', setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('locked'); } };
    assert.match(pendingRefFor(broken, 'x', 1, () => 'fresh'), /fresh/);
    assert.doesNotThrow(() => clearPendingRef(broken));
  });

  it('only a definite answer drops the reference; a lost connection or a busy key keeps it', () => {
    for (const failure of ['network', 'timeout', 'unavailable', 'signed-out']) {
      assert.equal(keepsPendingRef(failure, undefined), true, failure);
    }
    assert.equal(keepsPendingRef('conflict', 'IDEMPOTENCY_BUSY'), true);
    assert.equal(keepsPendingRef('conflict', undefined), true);
    assert.equal(keepsPendingRef('conflict', 'IDEMPOTENCY_KEY_REUSED'), true);
    assert.equal(keepsPendingRef('invalid', undefined), true);
    assert.equal(keepsPendingRef('conflict', 'ORDER_CART_CHANGED'), false);
    assert.equal(keepsPendingRef('rejected', 'ORDER_ADDRESS_INVALID'), false);
  });
});

describe('storage that cannot hold the reference, a stale answer and personal data', () => {
  it('a full storage still keeps the same reference for the same content within the session', () => {
    const full = { getItem: () => null, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
    let n = 0;
    const next = () => `ref-${(n += 1)}`;
    const first = pendingRefFor(full, 'order-A', 1000, next);
    assert.equal(pendingRefFor(full, 'order-A', 2000, next), first);
    assert.notEqual(pendingRefFor(full, 'order-B', 3000, next), first);
    assert.equal(n, 2);
  });

  it('a late answer of an older reference clears nothing of the newer one', () => {
    const store = memory();
    let n = 0;
    const next = () => `ref-${(n += 1)}`;
    const a = pendingRefFor(store, 'order-A', 1000, next);
    const b = pendingRefFor(store, 'order-B', 2000, next);
    assert.equal(clearPendingRefIf(store, a), false);
    assert.equal(pendingRefFor(store, 'order-B', 2500, next), b);
    assert.equal(clearPendingRefIf(store, b), true);
    assert.notEqual(pendingRefFor(store, 'order-B', 2600, next), b);
  });

  it('the storage holds a fingerprint of the order, not the name, phone or address', () => {
    const store = memory();
    pendingRefFor(store, JSON.stringify({ recipientName: 'Nguyen Van A', recipientPhone: '0912345678', addressText: '12 Le Loi' }), 1000, () => 'ref-1');
    const saved = [...[store.getItem('zalo-food-pending-order-v1')]].join('');
    assert.doesNotMatch(saved, /Nguyen|0912345678|Le Loi/);
    assert.equal(contentHash('a'), contentHash('a'));
    assert.notEqual(contentHash('a'), contentHash('b'));
  });
});

describe('a stale answer and two tabs', () => {
  it('another tab that wrote a newer reference is not cleared by an answer for the older one', () => {
    const shared = new Map();
    const tab = () => ({ getItem: (key) => shared.get(key) ?? null, setItem: (key, value) => shared.set(key, value), removeItem: (key) => shared.delete(key) });
    const one = tab();
    const two = tab();
    const a = pendingRefFor(one, 'order-A', 1000, () => 'ref-a');
    pendingRefFor(two, 'order-B', 2000, () => 'ref-b');
    assert.equal(clearPendingRefIf(one, a), false);
    assert.equal(shared.size, 1);
  });
});
