import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { FakeZaloIdentityPort } from '../../apps/backend/src/accounts/zalo-auth/fake-zalo-identity-port';
import { ZALO_IDENTITY_PORT } from '../../apps/backend/src/accounts/zalo-auth/zalo-identity-port';
import { m14RouteAnswer } from './support/m14-fake-route';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { ApiResponse, AuthApp, countRows, dataOf, errorCode, randomPhone, startAuthApp } from './support/auth-fixtures';
import { cleanupOrders, Customer, Dish, Json, newCustomer, newDish, openAllWeek, PRIVACY, TERMS } from './support/m10-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';

const CONSENT = { terms_version: TERMS, privacy_version: PRIVACY };
const ADDRESS = { address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội', lat: 21.0, lng: 105.82 };

describe('Zalo Mini App orders', () => {
  let app: AuthApp;
  let router: http.Server;
  let shop: ShopOwner;
  let pho: Dish;
  let appCustomer: Customer;
  let zaloAccess = '';
  let zaloPhoneToken = '';
  const extraCustomers: string[] = [];
  let zaloUserId = '';
  let zaloToken = '';
  let addedPolicy = false;

  const call = (token: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<ApiResponse> =>
    app.call(method, path, { bearer: token, ...(method === 'POST' ? { headers: { 'idempotency-key': randomUUID() } } : {}), ...(body === undefined ? {} : { body }) });

  async function setSwitch(value: boolean): Promise<void> {
    await app.pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at)
       VALUES ('zalo_ordering_enabled', $2, 1, $1::uuid, now())
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [shop.userId, value],
    );
  }

  async function place(token: string, extra: Record<string, unknown> = {}): Promise<ApiResponse> {
    const lines = [{ item_id: pho.itemId, quantity: 2 }];
    const draft = { shop_id: shop.shopId, lines, recipient_name: 'Người nhận', recipient_phone: '0912345678', address: ADDRESS };
    const previewResponse = await call(token, 'POST', '/customers/me/orders/preview', draft);
    expect([previewResponse.status, previewResponse.text.slice(0, 160)]).toEqual([200, previewResponse.text.slice(0, 160)]);
    const fee = (dataOf(previewResponse) as Json).fee as Json;
    return call(token, 'POST', '/customers/me/orders', {
      client_ref: randomUUID(),
      ...draft,
      lines: lines.map((line) => ({ ...line, unit_price_vnd: pho.price })),
      items_total_vnd: 90_000,
      expected_quote: { status: fee.status, distance_m: fee.distance_m, fee_vnd: fee.fee_vnd, reason: fee.reason, policy_version: fee.policy_version, snapshot: fee.snapshot },
      ...extra,
    });
  }

  beforeAll(async () => {
    router = http.createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(2.5, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    app = await startAuthApp(
      {},
      {
        relaxTimeouts: true,
        configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } },
        overrides: [
          { provide: ZALO_IDENTITY_PORT, useValue: new FakeZaloIdentityPort() },
          { provide: M14_ROUTING, useValue: { origin: `http://127.0.0.1:${(router.address() as AddressInfo).port}`, timeoutMs: 3000 } },
        ],
      },
    );
    await app.pool.query('DELETE FROM app.client_login_failures');
    await app.pool.query('DELETE FROM app.client_login_limits');
    shop = await createShopOwner(app);
    await openAllWeek(app, shop.shopId);
    pho = await newDish(app, shop.token, 'Phở bò', 45_000);
    appCustomer = await newCustomer(app, 'Khách App');
    const existing = await app.pool.query('SELECT 1 FROM app.shipping_fee_policy_versions LIMIT 1');
    if ((existing.rowCount ?? 0) === 0) {
      await app.pool.query(
        `INSERT INTO app.shipping_fee_policy_versions (version_id, version_no, schema_version, tiers, applied_by, applied_at) VALUES ($1::uuid, 1, 2, $2::jsonb, $3::uuid, now())`,
        [randomUUID(), JSON.stringify([{ from_m: 0, to_m: 3000, fee_vnd: 10000 }, { from_m: 3000, to_m: 6000, fee_vnd: 15000 }, { from_m: 6000, to_m: 10000, fee_vnd: 20000 }]), shop.userId],
      );
      addedPolicy = true;
    }
    await setSwitch(true);
    const phone = randomPhone();
    app.track(phone.normalized);
    zaloAccess = `fake:zid${Date.now().toString(36)}`;
    zaloPhoneToken = `fake:${phone.local}`;
    const login = await app.call('POST', '/zalo/auth/login', {
      body: { access_token: zaloAccess, phone_token: zaloPhoneToken, device_id: 'zalo-device-9001', consent: CONSENT, full_name: 'Khách Zalo' },
    });
    expect(login.status).toBe(200);
    zaloToken = String((dataOf(login) as Json).access_token);
    zaloUserId = (await app.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized])).rows[0]?.user_id as string;
  });

  afterAll(async () => {
    try {
      await app.pool.query("DELETE FROM app.system_settings WHERE setting_key = 'zalo_ordering_enabled'");
      await cleanupOrders(app, { shopIds: [shop.shopId], customerIds: [appCustomer.userId, zaloUserId, ...extraCustomers], drivers: [], userIds: [shop.userId, appCustomer.userId, zaloUserId, ...extraCustomers], policyAdded: addedPolicy });
    } finally {
      await app.close();
      await new Promise<void>((resolve) => router.close(() => resolve()));
    }
  });

  it('a Zalo session places an order that is marked ZALO; the shop sees the source; an app order stays APP', async () => {
    const placed = await place(zaloToken);
    expect([placed.status, placed.text.slice(0, 200)]).toEqual([201, placed.text.slice(0, 200)]);
    const order = dataOf(placed) as Json;
    expect(order.source).toBe('ZALO');
    expect(await countRows(app.pool, "SELECT 1 FROM app.orders WHERE order_id = $1::uuid AND source = 'ZALO'", [String(order.order_id)])).toBe(1);
    const mine = await call(zaloToken, 'GET', '/customers/me/orders');
    expect(mine.status).toBe(200);
    expect(JSON.stringify(dataOf(mine))).toContain('"source":"ZALO"');
    const read = await call(zaloToken, 'GET', `/customers/me/orders/${String(order.order_id)}`);
    expect(read.status).toBe(200);
    const asShop = await call(shop.token, 'GET', `/shop/me/orders/${String(order.order_id)}`);
    expect(asShop.status).toBe(200);
    expect((dataOf(asShop) as Json).source).toBe('ZALO');
    const appOrder = await place(appCustomer.token);
    expect(appOrder.status).toBe(201);
    expect((dataOf(appOrder) as Json).source).toBe('APP');
  });

  it('a Zalo order leaves the cart of the linked app account alone; an app order still clears it', async () => {
    const cartLines = JSON.stringify([{ item_id: pho.itemId, quantity: 1, note: null, name: 'Phở bò' }]);
    const cartSql = `INSERT INTO app.customer_carts (user_id, shop_id, lines, note, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, $3::jsonb, NULL, 1, now(), now()) ON CONFLICT (user_id) DO NOTHING`;
    await app.pool.query(cartSql, [zaloUserId, shop.shopId, cartLines]);
    expect((await place(zaloToken)).status).toBe(201);
    expect(await countRows(app.pool, 'SELECT 1 FROM app.customer_carts WHERE user_id = $1::uuid', [zaloUserId])).toBe(1);
    await app.pool.query(cartSql, [appCustomer.userId, shop.shopId, cartLines]);
    expect((await place(appCustomer.token)).status).toBe(201);
    expect(await countRows(app.pool, 'SELECT 1 FROM app.customer_carts WHERE user_id = $1::uuid', [appCustomer.userId])).toBe(0);
  });

  it('the order views tell a Zalo order from an app order: customer flags, shop source, delivery order_source', async () => {
    const freshPhone = randomPhone();
    app.track(freshPhone.normalized);
    const freshLogin = await app.call('POST', '/zalo/auth/login', {
      body: { access_token: `fake:zid${Date.now().toString(36)}b`, phone_token: `fake:${freshPhone.local}`, device_id: 'zalo-device-9003', consent: CONSENT, full_name: 'Khách Zalo Hai' },
    });
    expect(freshLogin.status).toBe(200);
    const freshToken = String((dataOf(freshLogin) as Json).access_token);
    const freshUser = (await app.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [freshPhone.normalized])).rows[0]?.user_id as string;
    extraCustomers.push(freshUser);
    const freshApp = await newCustomer(app, 'Khách App Hai');
    extraCustomers.push(freshApp.userId);
    const zaloPlaced = dataOf(await place(freshToken)) as Json;
    const appPlaced = dataOf(await place(freshApp.token)) as Json;
    const zaloRead = dataOf(await call(freshToken, 'GET', `/customers/me/orders/${String(zaloPlaced.order_id)}`)) as Json;
    const appRead = dataOf(await call(freshApp.token, 'GET', `/customers/me/orders/${String(appPlaced.order_id)}`)) as Json;
    expect(zaloRead.source).toBe('ZALO');
    expect(appRead.source).toBe('APP');
    expect(zaloRead.can).toMatchObject({ edit: false, reorder: false, request_address_change: false, cancel_address_change: false });
    expect(appRead.can).toMatchObject({ edit: true, reorder: true });
    for (const [placed, expected] of [[zaloPlaced, 'ZALO'], [appPlaced, 'APP']] as const) {
      const id = String(placed.order_id);
      const asShop = dataOf(await call(shop.token, 'GET', `/shop/me/orders/${id}`)) as Json;
      expect(asShop.source).toBe(expected);
      const confirmed = dataOf(await call(shop.token, 'POST', `/shop/me/orders/${id}/confirm`, { expected_version: (placed as Json).version })) as Json;
      const called = await call(shop.token, 'POST', `/shop/me/orders/${id}/call-shipper`, { expected_version: confirmed.version });
      expect([called.status, called.text.slice(0, 160)]).toEqual([201, called.text.slice(0, 160)]);
      const delivery = (dataOf(called) as Json).delivery as Json;
      expect(delivery.order_source).toBe(expected);
    }
  });

  it('the client cannot choose the source: a body field is ignored or refused, never stored', async () => {
    const response = await place(appCustomer.token, { source: 'ZALO' });
    if (response.status === 201) {
      expect((dataOf(response) as Json).source).toBe('APP');
    } else {
      expect(response.status).toBe(400);
    }
  });

  it('a Zalo session may cancel its own order but cannot reach chat, edit or reorder', async () => {
    const order = dataOf(await place(zaloToken)) as Json;
    const id = String(order.order_id);
    for (const [method, path] of [
      ['GET', `/customers/me/orders/${id}/chat`],
      ['POST', `/customers/me/orders/${id}/chat`],
      ['POST', `/customers/me/orders/${id}/edit`],
      ['POST', `/customers/me/orders/${id}/reorder`],
    ] as const) {
      const response = await call(zaloToken, method, path, method === 'POST' ? {} : undefined);
      expect([path, response.status, errorCode(response)]).toEqual([path, 403, 'ZALO_SESSION_FORBIDDEN']);
    }
    const cancelled = await call(zaloToken, 'POST', `/customers/me/orders/${id}/cancel`, { expected_version: order.version, reason: 'Đổi ý' });
    expect([cancelled.status, cancelled.text.slice(0, 200)]).toEqual([200, cancelled.text.slice(0, 200)]);
  });

  it('with the switch off a Zalo session cannot place a new order but can still see its orders; the app customer is not affected', async () => {
    await setSwitch(false);
    try {
      const before = await countRows(app.pool, 'SELECT 1 FROM app.orders WHERE customer_user_id = $1::uuid', [zaloUserId]);
      const listed = await call(zaloToken, 'GET', '/customers/me/orders');
      expect(listed.status).toBe(200);
      const previewRefused = await call(zaloToken, 'POST', '/customers/me/orders/preview', { shop_id: shop.shopId, lines: [{ item_id: pho.itemId, quantity: 2 }], recipient_name: 'Người nhận', recipient_phone: '0912345678', address: ADDRESS });
      expect([previewRefused.status, errorCode(previewRefused)]).toEqual([403, 'ZALO_ORDERING_DISABLED']);
      const placeRefused = await call(zaloToken, 'POST', '/customers/me/orders', { client_ref: randomUUID(), shop_id: shop.shopId, lines: [{ item_id: pho.itemId, quantity: 2, unit_price_vnd: pho.price }] });
      expect([placeRefused.status, errorCode(placeRefused)]).toEqual([403, 'ZALO_ORDERING_DISABLED']);
      const me = await call(zaloToken, 'GET', '/zalo/session/me');
      expect([me.status, errorCode(me)]).toEqual([403, 'ZALO_ORDERING_DISABLED']);
      const appPlaced = await place(appCustomer.token);
      expect(appPlaced.status).toBe(201);
      expect(await countRows(app.pool, 'SELECT 1 FROM app.orders WHERE customer_user_id = $1::uuid', [zaloUserId])).toBe(before);
    } finally {
      await setSwitch(true);
    }
    expect((await call(zaloToken, 'GET', '/customers/me/orders')).status).toBe(200);
  });
  it('a Zalo session can log out while the switch is off, and the token stays dead after the switch is back on', async () => {
    const login = await app.call('POST', '/zalo/auth/login', {
      body: { access_token: zaloAccess, phone_token: zaloPhoneToken, device_id: 'zalo-device-9002', consent: CONSENT },
    });
    expect([login.status, login.text.slice(0, 160)]).toEqual([200, login.text.slice(0, 160)]);
    const token = String((dataOf(login) as Json).access_token);
    await setSwitch(false);
    try {
      expect((await call(token, 'GET', '/zalo/session/me')).status).toBe(403);
      const out = await call(token, 'POST', '/zalo/session/logout');
      expect(out.status).toBe(204);
    } finally {
      await setSwitch(true);
    }
    const after = await call(token, 'GET', '/zalo/session/me');
    expect([after.status, errorCode(after)]).toEqual([401, 'SESSION_REVOKED']);
  });
});
