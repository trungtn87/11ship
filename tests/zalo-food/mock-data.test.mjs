import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mockAnswer } from '../../apps/zalo-food/src/mock-data.ts';

describe('mockAnswer', () => {
  it('lists the test area, categories and shops', () => {
    assert.equal(mockAnswer('/v1/service-areas').length, 1);
    assert.equal(mockAnswer('/v1/menu-categories').length, 2);
    assert.equal(mockAnswer('/v1/discovery/shops?area_id=x&limit=20&offset=0').shops.length, 3);
  });

  it('filters by the search term and returns nothing for a term that matches no shop', () => {
    assert.equal(mockAnswer('/v1/discovery/shops?q=th%E1%BB%AD%201').shops.length, 1);
    assert.equal(mockAnswer('/v1/discovery/shops?q=zzzz').shops.length, 0);
    assert.equal(mockAnswer('/v1/discovery/dishes?q=zzzz').dishes.length, 0);
  });

  it('resolves a point inside the area and not one outside', () => {
    assert.notEqual(mockAnswer('/v1/service-areas/resolve?latitude=22.67&longitude=106.26'), null);
    assert.equal(mockAnswer('/v1/service-areas/resolve?latitude=10.0&longitude=106.26'), null);
  });

  it('serves a shop menu and refuses unknown paths and shop ids', () => {
    const shop = mockAnswer('/v1/discovery/shops').shops[0];
    const menu = mockAnswer(`/v1/shops/${shop.shop_id}`);
    assert.equal(menu.name, shop.name);
    assert.ok(menu.categories.every((category) => category.items.length > 0));
    assert.equal(mockAnswer('/v1/shops/00000000-0000-4000-8000-0000000009ff'), undefined);
    assert.equal(mockAnswer('/v1/customers/me/orders'), undefined);
    assert.equal(mockAnswer('/v1/anything-else'), undefined);
  });

  it('never exposes a real name or address', () => {
    const text = JSON.stringify([mockAnswer('/v1/discovery/shops'), mockAnswer('/v1/discovery/dishes')]);
    assert.match(text, /Quán thử/);
    assert.doesNotMatch(text, /https?:/);
  });
});
