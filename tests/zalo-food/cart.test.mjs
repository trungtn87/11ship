import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addItem, changeQuantity, clearCart, CART_KEY, formatVnd, itemCount, loadCart, MAX_LINE_QUANTITY, subtotalVnd } from '../../apps/zalo-food/src/cart.ts';

const memory = () => {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
};
const shopA = { shopId: 'shop-a', shopName: 'Quán A' };
const shopB = { shopId: 'shop-b', shopName: 'Quán B' };
const pho = { itemId: 'pho', name: 'Phở', priceVnd: 45000 };
const bun = { itemId: 'bun', name: 'Bún', priceVnd: 40000 };

describe('zalo food cart', () => {
  it('starts empty', () => {
    assert.equal(loadCart(memory()), undefined);
    assert.equal(itemCount(undefined), 0);
    assert.equal(subtotalVnd(undefined), 0);
  });

  it('adds, merges lines and totals', () => {
    const store = memory();
    addItem(store, shopA, pho);
    addItem(store, shopA, pho);
    addItem(store, shopA, bun);
    const cart = loadCart(store);
    assert.equal(itemCount(cart), 3);
    assert.equal(subtotalVnd(cart), 130000);
  });

  it('refuses an item from another shop without touching the cart', () => {
    const store = memory();
    addItem(store, shopA, pho);
    assert.deepEqual(addItem(store, shopB, bun), { kind: 'other-shop' });
    assert.equal(loadCart(store).shopId, 'shop-a');
  });

  it('caps a line quantity', () => {
    const store = memory();
    for (let i = 0; i < MAX_LINE_QUANTITY; i += 1) {
      addItem(store, shopA, pho);
    }
    assert.deepEqual(addItem(store, shopA, pho), { kind: 'limit' });
    assert.equal(itemCount(loadCart(store)), MAX_LINE_QUANTITY);
  });

  it('removes a line at zero and empties the cart', () => {
    const store = memory();
    addItem(store, shopA, pho);
    assert.equal(changeQuantity(store, 'pho', -1), undefined);
    assert.equal(store.getItem(CART_KEY), null);
  });

  it('survives corrupt storage', () => {
    const store = memory();
    store.setItem(CART_KEY, '{not json');
    assert.equal(loadCart(store), undefined);
    store.setItem(CART_KEY, JSON.stringify({ shopId: 's', shopName: 'n', lines: [{ itemId: 'x', name: 'x', priceVnd: -1, quantity: 1 }, { itemId: 'y', name: 'y', priceVnd: 5, quantity: 999 }] }));
    assert.equal(loadCart(store), undefined);
  });

  it('keeps working when storage throws', () => {
    const broken = { getItem: () => null, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
    assert.equal(addItem(broken, shopA, pho).kind, 'ok');
    assert.doesNotThrow(() => clearCart(broken));
  });

  it('formats money', () => {
    assert.match(formatVnd(160000), /^160[.,\s]000đ$/);
  });
});
