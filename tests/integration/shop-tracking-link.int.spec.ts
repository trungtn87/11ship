import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { m14RouteAnswer } from './support/m14-fake-route';
import { ApiResponse, AuthApp, countRows, dataOf, startAuthApp } from './support/auth-fixtures';
import { cleanupOrders, codeOf, Customer, Dish, Json, newCustomer, newDish, openAllWeek, PRIVACY, TERMS } from './support/m10-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';

const ADDRESS = { address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội', lat: 21.0, lng: 105.82 };

describe('shop tracking link', () => {
  let app: AuthApp;
  let router: http.Server;
  let shop: ShopOwner;
  let otherShop: ShopOwner;
  let customer: Customer;
  const customers: Customer[] = [];
  let pho: Dish;
  let addedPolicy = false;

  const call = (token: string, method: 'GET' | 'POST', path: string, body?: unknown, key: string = randomUUID()): Promise<ApiResponse> =>
    app.call(method, path, { bearer: token, ...(method === 'POST' ? { headers: { 'idempotency-key': key } } : {}), ...(body === undefined ? {} : { body }) });
  const ok = (response: ApiResponse, status = 200): Json => {
    expect([response.status, response.text.slice(0, 200)]).toEqual([status, response.text.slice(0, 200)]);
    return dataOf(response) as Json;
  };

  async function calledDelivery(): Promise<string> {
    customer = await newCustomer(app, 'Khách');
    customers.push(customer);
    const lines = [{ item_id: pho.itemId, quantity: 2 }];
    const draft = { shop_id: shop.shopId, lines, recipient_name: 'Người nhận', recipient_phone: '0912345678', address: ADDRESS };
    const preview = ok(await call(customer.token, 'POST', '/customers/me/orders/preview', draft));
    const fee = preview.fee as Json;
    const order = ok(
      await call(customer.token, 'POST', '/customers/me/orders', {
        client_ref: randomUUID(),
        ...draft,
        lines: lines.map((line) => ({ ...line, unit_price_vnd: pho.price })),
        items_total_vnd: 90_000,
        expected_quote: { status: fee.status, distance_m: fee.distance_m, fee_vnd: fee.fee_vnd, reason: fee.reason, policy_version: fee.policy_version, snapshot: fee.snapshot },
      }),
      201,
    );
    const confirmed = ok(await call(shop.token, 'POST', `/shop/me/orders/${String(order.order_id)}/confirm`, { expected_version: order.version }));
    const made = ok(await call(shop.token, 'POST', `/shop/me/orders/${String(order.order_id)}/call-shipper`, { expected_version: confirmed.version }), 201);
    return String((made.delivery as Json).delivery_id);
  }

  beforeAll(async () => {
    router = http.createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(2.5, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
    app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } }, overrides: [{ provide: M14_ROUTING, useValue: { origin, timeoutMs: 3000 } }] });
    shop = await createShopOwner(app);
    otherShop = await createShopOwner(app);
    await openAllWeek(app, shop.shopId);
    pho = await newDish(app, shop.token, 'Phở bò', 45_000);
    const existing = await app.pool.query('SELECT 1 FROM app.shipping_fee_policy_versions LIMIT 1');
    if ((existing.rowCount ?? 0) === 0) {
      await app.pool.query(
        `INSERT INTO app.shipping_fee_policy_versions (version_id, version_no, schema_version, tiers, applied_by, applied_at) VALUES ($1::uuid, 1, 2, $2::jsonb, $3::uuid, now())`,
        [randomUUID(), JSON.stringify([{ from_m: 0, to_m: 3000, fee_vnd: 10000 }, { from_m: 3000, to_m: 6000, fee_vnd: 15000 }, { from_m: 6000, to_m: 10000, fee_vnd: 20000 }]), shop.userId],
      );
      addedPolicy = true;
    }
  });

  afterAll(async () => {
    await cleanupOrders(app, { shopIds: [shop.shopId, otherShop.shopId], customerIds: customers.map((c) => c.userId), drivers: [], userIds: [shop.userId, otherShop.userId, ...customers.map((c) => c.userId)] });
    if (addedPolicy) {
      await app.pool.query('DELETE FROM app.shipping_fee_policy_versions WHERE applied_by = $1::uuid', [shop.userId]);
    }
    await app.close();
    await new Promise<void>((resolve) => router.close(() => resolve()));
  });

  it('the shop creates a tracking link for its own delivery; the public page opens; a second link replaces the first; revoke ends it; each step is audited', async () => {
    const deliveryId = await calledDelivery();
    const first = ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {}), 201);
    expect(String(first.tracking_url)).toContain(`/t/${String(first.token)}`);
    expect((await app.call('GET', `/public/tracking/${String(first.token)}`)).status).toBe(200);
    const second = ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {}), 201);
    expect(second.token).not.toBe(first.token);
    expect(((await app.call('GET', `/public/tracking/${String(first.token)}`)).body as { data?: { status?: string } }).data?.status).toBe('EXPIRED');
    expect(((await app.call('GET', `/public/tracking/${String(second.token)}`)).body as { data?: { status?: string } }).data?.status).not.toBe('EXPIRED');
    expect(ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link/revoke`, {}))).toEqual({ revoked: true });
    expect(((await app.call('GET', `/public/tracking/${String(second.token)}`)).body as { data?: { status?: string } }).data?.status).toBe('EXPIRED');
    expect(await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE action = 'delivery.shop_tracking_link.create.v1' AND resource_id = $1", [deliveryId])).toBe(2);
    expect(await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE action = 'delivery.shop_tracking_link.revoke.v1' AND resource_id = $1", [deliveryId])).toBe(1);
  });

  it('the public page does not state what the recipient pays while the delivery fee is not settled, and states it once it is', async () => {
    const deliveryId = await calledDelivery();
    const made = ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {}), 201);
    const read = async (): Promise<Json> => dataOf(await app.call('GET', `/public/tracking/${String(made.token)}`)) as Json;
    const setFee = async (sql: string): Promise<void> => {
      const client = await app.pool.connect();
      try {
        await client.query('ALTER TABLE app.deliveries DISABLE TRIGGER USER');
        await client.query(sql, [deliveryId]);
      } finally {
        await client.query('ALTER TABLE app.deliveries ENABLE TRIGGER USER');
        client.release();
      }
    };
    await setFee("UPDATE app.deliveries SET fee_mode = 'AGREED', fee_payer = 'CUSTOMER', fee_vnd = NULL WHERE delivery_id = $1::uuid");
    expect((await read()).recipient_pays_vnd).toBeNull();
    await setFee('UPDATE app.deliveries SET fee_vnd = 15000 WHERE delivery_id = $1::uuid');
    expect(typeof (await read()).recipient_pays_vnd).toBe('number');
  });

  it('the same idempotency key returns the same link and creates one row; no body fields are accepted', async () => {
    const deliveryId = await calledDelivery();
    const key = randomUUID();
    const a = ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {}, key), 201);
    const b = ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {}, key), 201);
    expect(b.token).toBe(a.token);
    expect(await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE action = 'delivery.shop_tracking_link.create.v1' AND resource_id = $1", [deliveryId])).toBe(1);
    const extra = await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, { share_location: true });
    expect(extra.status).toBe(400);
  });

  it('another shop, the customer, a stranger and an unknown delivery cannot create or revoke it; nothing is written', async () => {
    const deliveryId = await calledDelivery();
    const link = ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {}), 201);
    const before = await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE action LIKE 'delivery.shop_tracking_link.%' AND resource_id = $1", [deliveryId]);
    const other = await call(otherShop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {});
    expect([other.status, codeOf(other)]).toEqual([404, 'DELIVERY_NOT_FOUND']);
    const otherRevoke = await call(otherShop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link/revoke`, {});
    expect([otherRevoke.status, codeOf(otherRevoke)]).toEqual([404, 'DELIVERY_NOT_FOUND']);
    expect((await call(customer.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {})).status).toBeGreaterThanOrEqual(400);
    expect((await app.call('POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, { headers: { 'idempotency-key': randomUUID() }, body: {} })).status).toBe(401);
    const unknown = await call(shop.token, 'POST', `/shop/me/deliveries/${randomUUID()}/tracking-link`, {});
    expect([unknown.status, codeOf(unknown)]).toEqual([404, 'DELIVERY_NOT_FOUND']);
    expect(((await app.call('GET', `/public/tracking/${String(link.token)}`)).body as { data?: { status?: string } }).data?.status).not.toBe('EXPIRED');
    expect(await countRows(app.pool, "SELECT 1 FROM app.audit_logs WHERE action LIKE 'delivery.shop_tracking_link.%' AND resource_id = $1", [deliveryId])).toBe(before);
  });

  it('a delivery the shop cancelled can no longer get a link', async () => {
    const deliveryId = await calledDelivery();
    const read = ok(await call(shop.token, 'GET', `/shop/me/deliveries/${deliveryId}`));
    ok(await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/cancel`, { reason: 'Hết món', expected_version: read.version }));
    const refused = await call(shop.token, 'POST', `/shop/me/deliveries/${deliveryId}/tracking-link`, {});
    expect([refused.status, codeOf(refused)]).toEqual([409, 'DELIVERY_STATE_CONFLICT']);
  });
});
