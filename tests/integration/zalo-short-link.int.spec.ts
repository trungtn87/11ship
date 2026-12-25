import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AuthApp, countRows, dataOf, startAuthApp } from './support/auth-fixtures';
import { newCustomer } from './support/m10-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';

describe('Zalo shop short link', () => {
  let app: AuthApp;
  let first: ShopOwner;
  let second: ShopOwner;
  const savedId = process.env.ZALO_MINIAPP_ID;

  const open = (path: string): Promise<Response> => fetch(`${app.running.baseUrl}${path}`, { redirect: 'manual' });
  const link = (token: string) => app.call('GET', '/shop/me/zalo-link', { bearer: token });

  beforeAll(async () => {
    process.env.ZALO_MINIAPP_ID = 'testminiapp123';
    app = await startAuthApp({}, { relaxTimeouts: true });
    first = await createShopOwner(app);
    second = await createShopOwner(app);
    await app.pool.query(`UPDATE app.shops SET name = 'Phở Hà Nội' WHERE shop_id = ANY($1::uuid[])`, [[first.shopId, second.shopId]]);
  });

  afterAll(async () => {
    await app.pool.query('DELETE FROM app.shop_short_links WHERE shop_id = ANY($1::uuid[])', [[first.shopId, second.shopId]]);
    if (savedId === undefined) {
      delete process.env.ZALO_MINIAPP_ID;
    } else {
      process.env.ZALO_MINIAPP_ID = savedId;
    }
    await app.close();
  });

  it('a shop gets a readable slug, the same slug on every later call, and one audit row; a second shop with the same name gets a numbered slug', async () => {
    const a = dataOf(await link(first.token));
    expect(a.slug).toBe('pho-ha-noi');
    expect(a.enabled).toBe(true);
    expect(String(a.url)).toMatch(/\/zl\/pho-ha-noi$/);
    expect(dataOf(await link(first.token)).slug).toBe('pho-ha-noi');
    expect(await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE action = 'shop.zalo_short_link.create.v1' AND resource_id = $1", [first.shopId])).toBe(1);
    expect(dataOf(await link(second.token)).slug).toBe('pho-ha-noi-2');
  });

  it('the slug stays the same after the shop is renamed and the old link still works', async () => {
    await app.pool.query(`UPDATE app.shops SET name = 'Tên Mới Hoàn Toàn' WHERE shop_id = $1::uuid`, [first.shopId]);
    expect(dataOf(await link(first.token)).slug).toBe('pho-ha-noi');
    const response = await open('/zl/pho-ha-noi');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`https://zalo.me/s/testminiapp123/?shop=${first.shopId}`);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('an unknown, malformed, over-long or inactive-shop slug gets a polite 404 page and never a redirect', async () => {
    for (const path of ['/zl/khong-co-quan-nay', '/zl/Pho_Ha_Noi', '/zl/--', `/zl/${'a'.repeat(200)}`, '/zl/pho%20ha']) {
      const response = await open(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).toContain('chưa mở nhận đơn qua Zalo');
    }
    await app.pool.query(`UPDATE app.shops SET status = 'DISABLED' WHERE shop_id = $1::uuid`, [second.shopId]);
    try {
      expect((await open('/zl/pho-ha-noi-2')).status).toBe(404);
    } finally {
      await app.pool.query(`UPDATE app.shops SET status = 'ACTIVE' WHERE shop_id = $1::uuid`, [second.shopId]);
    }
    expect((await open('/zl/pho-ha-noi-2')).status).toBe(302);
  });

  it('without a configured Mini App id the link answers 404 and the shop endpoint reports it disabled', async () => {
    delete process.env.ZALO_MINIAPP_ID;
    try {
      expect((await open('/zl/pho-ha-noi')).status).toBe(404);
      expect(dataOf(await link(first.token)).enabled).toBe(false);
    } finally {
      process.env.ZALO_MINIAPP_ID = 'testminiapp123';
    }
  });

  it('only a signed-in shop owner reads the link: anonymous and customer sessions are refused and nothing is created', async () => {
    const customer = await newCustomer(app, 'Khách');
    const before = await countRows(app.pool, 'SELECT 1 FROM app.shop_short_links');
    expect((await app.call('GET', '/shop/me/zalo-link')).status).toBe(401);
    expect((await link(customer.token)).status).toBeGreaterThanOrEqual(400);
    expect((await app.call('GET', '/shop/me/zalo-link?x=1', { bearer: first.token })).status).toBe(400);
    expect(await countRows(app.pool, 'SELECT 1 FROM app.shop_short_links')).toBe(before);
  });

  it('an owner session whose active role is not SHOP gets no link and no row is created', async () => {
    const other = await createShopOwner(app);
    try {
      await app.pool.query(`UPDATE app.sessions SET active_role = 'DRIVER' WHERE session_id = $1::uuid`, [other.sessionId]);
      const before = await countRows(app.pool, 'SELECT 1 FROM app.shop_short_links');
      expect((await link(other.token)).status).toBeGreaterThanOrEqual(400);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.shop_short_links')).toBe(before);
    } finally {
      await app.pool.query('DELETE FROM app.shop_short_links WHERE shop_id = $1::uuid', [other.shopId]);
    }
  });

  it('two requests at the same time for one shop create exactly one row', async () => {
    const racer = await createShopOwner(app);
    try {
      await app.pool.query(`UPDATE app.shops SET name = 'Cơm Tấm Đua' WHERE shop_id = $1::uuid`, [racer.shopId]);
      const answers = await Promise.all([link(racer.token), link(racer.token), link(racer.token)]);
      expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(new Set(answers.map((r) => dataOf(r).slug)).size).toBe(1);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.shop_short_links WHERE shop_id = $1::uuid', [racer.shopId])).toBe(1);
    } finally {
      await app.pool.query('DELETE FROM app.shop_short_links WHERE shop_id = $1::uuid', [racer.shopId]);
    }
  });
});
