import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { ApiResponse, AuthApp, countRows, dataOf, startAuthApp } from './support/auth-fixtures';
import { cleanupOrders, codeOf, Customer, Dish, Json, newCustomer, newDish, openAllWeek, PRIVACY, TERMS } from './support/m10-fixtures';
import { m14RouteAnswer } from './support/m14-fake-route';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';

const OPEN_LIMIT = { status: 429, code: 'ORDER_OPEN_LIMIT_REACHED' };
const RATE_LIMIT = { status: 429, code: 'ORDER_RATE_LIMITED' };

describe('L1 — limits on new customer orders', () => {
  let app: AuthApp;
  let router: http.Server;
  let shop: ShopOwner;
  let dish: Dish;
  let policyVersion = 1;
  let addedPolicy = false;
  let routeBarrier = 0;
  const held: (() => void)[] = [];
  const customers: string[] = [];

  beforeAll(async () => {
    router = http.createServer(async (request, response) => {
      request.resume();
      if (routeBarrier > 0) {
        await new Promise<void>((resolve) => {
          held.push(resolve);
          if (held.length === routeBarrier) {
            routeBarrier = 0;
            for (const release of held.splice(0)) release();
          }
        });
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(2.5, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
    app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } }, overrides: [{ provide: M14_ROUTING, useValue: { origin, timeoutMs: 3000 } }] });
    shop = await createShopOwner(app);
    await openAllWeek(app, shop.shopId);
    dish = await newDish(app, shop.token, 'Phở bò', 45_000);
    const existing = await app.pool.query('SELECT 1 FROM app.shipping_fee_policy_versions LIMIT 1');
    if ((existing.rowCount ?? 0) === 0) {
      await app.pool.query(
        `INSERT INTO app.shipping_fee_policy_versions (version_id, version_no, schema_version, tiers, applied_by, applied_at) VALUES ($1::uuid, 1, 2, $2::jsonb, $3::uuid, now())`,
        [randomUUID(), JSON.stringify([{ from_m: 0, to_m: 3000, fee_vnd: 10000 }, { from_m: 3000, to_m: 6000, fee_vnd: 15000 }, { from_m: 6000, to_m: 10000, fee_vnd: 20000 }]), shop.userId],
      );
      addedPolicy = true;
    }
    const active = await app.pool.query<{ version_no: string }>('SELECT version_no::text AS version_no FROM app.shipping_fee_policy_versions ORDER BY version_no DESC LIMIT 1');
    policyVersion = Number(active.rows[0]?.version_no ?? 1);
  });

  afterAll(async () => {
    await cleanupOrders(app, { shopIds: [shop.shopId], customerIds: customers, drivers: [], userIds: [...customers, shop.userId], policyAdded: addedPolicy });
    await app.close();
    await new Promise<void>((resolve) => router.close(() => resolve()));
  });

  async function customer(): Promise<Customer> {
    const created = await newCustomer(app);
    customers.push(created.userId);
    return created;
  }
  const checkout = (): Json => ({
    client_ref: randomUUID(),
    shop_id: shop.shopId,
    lines: [{ item_id: dish.itemId, quantity: 1, unit_price_vnd: dish.price }],
    items_total_vnd: dish.price,
    recipient_name: 'Người nhận',
    recipient_phone: '0912345678',
    address: { address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội', lat: 21.0, lng: 105.82 },
    expected_quote: { status: 'PRICED', distance_m: 2500, fee_vnd: 10_000, reason: null, policy_version: policyVersion, snapshot: '21,105.8>21,105.82' },
  });
  const scheduledCheckout = (): Json => ({ ...checkout(), scheduled_for: new Date(Date.now() + 2 * 60 * 60_000).toISOString() });
  const send = (c: Customer, body: Json = checkout(), key: string = randomUUID()): Promise<ApiResponse> =>
    app.call('POST', '/customers/me/orders', { bearer: c.token, headers: { 'idempotency-key': key }, body });
  const ok = (response: ApiResponse, status = 201): Json => {
    expect([response.status, response.text.slice(0, 300)]).toEqual([status, response.text.slice(0, 300)]);
    return dataOf(response) as Json;
  };
  const refused = (response: ApiResponse): { status: number; code: string | undefined } => ({ status: response.status, code: codeOf(response) });
  const cancel = async (c: Customer, order: Json): Promise<void> => {
    ok(await app.call('POST', `/customers/me/orders/${String(order.order_id)}/cancel`, { bearer: c.token, headers: { 'idempotency-key': randomUUID() }, body: { expected_version: order.version } }), 200);
  };
  const orderCount = (c: Customer): Promise<number> => countRows(app.pool, 'SELECT 1 FROM app.orders WHERE customer_user_id = $1::uuid', [c.userId]);

  async function rewriteOrders(sql: string, values: unknown[]): Promise<void> {
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER USER');
      await client.query(sql, values);
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  const age = (orderId: unknown, minutes: number): Promise<void> =>
    rewriteOrders(`UPDATE app.orders SET created_at = created_at - make_interval(mins => $2::int), updated_at = updated_at WHERE order_id = $1::uuid`, [orderId, minutes]);
  async function placeAndCancel(c: Customer, times: number): Promise<Json[]> {
    const placed: Json[] = [];
    for (let i = 0; i < times; i += 1) {
      const order = ok(await send(c));
      await cancel(c, order);
      placed.push(order);
    }
    return placed;
  }

  it('lets the third open order through and refuses the fourth without creating it, for that customer only', async () => {
    const buyer = await customer();
    const other = await customer();
    for (let i = 0; i < 3; i += 1) ok(await send(buyer));
    const fourth = await send(buyer);
    expect(refused(fourth)).toEqual(OPEN_LIMIT);
    expect(fourth.text).toContain('chưa hoàn tất');
    expect(await orderCount(buyer)).toBe(3);
    ok(await send(other));
  });

  it('counts a confirmed order as open', async () => {
    const buyer = await customer();
    const first = ok(await send(buyer));
    ok(await send(buyer));
    ok(await send(buyer));
    ok(await app.call('POST', `/shop/me/orders/${String(first.order_id)}/confirm`, { bearer: shop.token, headers: { 'idempotency-key': randomUUID() }, body: { expected_version: first.version } }), 200);
    expect(refused(await send(buyer))).toEqual(OPEN_LIMIT);
  });

  it('frees a slot when an order is cancelled or completed', async () => {
    const buyer = await customer();
    const first = ok(await send(buyer));
    const second = ok(await send(buyer));
    ok(await send(buyer));
    await cancel(buyer, first);
    ok(await send(buyer));
    expect(refused(await send(buyer))).toEqual(OPEN_LIMIT);
    await rewriteOrders(
      `UPDATE app.orders SET status = 'COMPLETED', confirmed_at = created_at, ready_at = created_at, ended_at = clock_timestamp(), end_actor = 'SHOP' WHERE order_id = $1::uuid`,
      [second.order_id],
    );
    ok(await send(buyer));
    expect(refused(await send(buyer))).toEqual(OPEN_LIMIT);
  });

  it('allows ten new orders in sixty minutes, cancelled ones included, refuses the eleventh and allows again afterwards', async () => {
    const buyer = await customer();
    const other = await customer();
    const placed = await placeAndCancel(buyer, 10);
    const eleventh = await send(buyer);
    expect(refused(eleventh)).toEqual(RATE_LIMIT);
    expect(eleventh.text).toContain('thử lại sau');
    expect(await orderCount(buyer)).toBe(10);
    ok(await send(other));
    for (const order of placed) await age(order.order_id, 59);
    expect(refused(await send(buyer))).toEqual(RATE_LIMIT);
    await age(placed[0]?.order_id, 2);
    ok(await send(buyer));
    expect(refused(await send(buyer))).toEqual(RATE_LIMIT);
  });

  it('does not count open scheduled orders against the open limit', async () => {
    const buyer = await customer();
    for (let i = 0; i < 3; i += 1) ok(await send(buyer, scheduledCheckout()));
    for (let i = 0; i < 3; i += 1) ok(await send(buyer));
    expect(refused(await send(buyer))).toEqual(OPEN_LIMIT);
    expect(await orderCount(buyer)).toBe(6);
  });

  it('lets a new scheduled order through when three immediate orders are open', async () => {
    const buyer = await customer();
    for (let i = 0; i < 3; i += 1) ok(await send(buyer));
    expect(ok(await send(buyer, scheduledCheckout())).scheduled_for).not.toBeNull();
    expect(refused(await send(buyer))).toEqual(OPEN_LIMIT);
    expect(await orderCount(buyer)).toBe(4);
  });

  it('counts scheduled orders in the hourly limit', async () => {
    const buyer = await customer();
    for (let i = 0; i < 10; i += 1) ok(await send(buyer, scheduledCheckout()));
    expect(refused(await send(buyer, scheduledCheckout()))).toEqual(RATE_LIMIT);
    expect(refused(await send(buyer))).toEqual(RATE_LIMIT);
    expect(await orderCount(buyer)).toBe(10);
  });

  it('lets only one of two simultaneous orders take the last open slot', async () => {
    for (let round = 0; round < 3; round += 1) {
      const buyer = await customer();
      ok(await send(buyer));
      ok(await send(buyer));
      routeBarrier = 2;
      const results = await Promise.all([send(buyer), send(buyer)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 429]);
      expect(results.filter((r) => r.status === 429).map(refused)).toEqual([OPEN_LIMIT]);
      expect(await orderCount(buyer)).toBe(3);
    }
  });

  it('lets only one of two simultaneous orders take the last place of the hour', async () => {
    const buyer = await customer();
    await placeAndCancel(buyer, 9);
    routeBarrier = 2;
    const results = await Promise.all([send(buyer), send(buyer)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 429).map(refused)).toEqual([RATE_LIMIT]);
    expect(await orderCount(buyer)).toBe(10);
  });

  it('answers a repeated request with the earlier order at the open limit and does not count it', async () => {
    const buyer = await customer();
    const body = checkout();
    const key = randomUUID();
    const first = ok(await send(buyer, body, key));
    ok(await send(buyer, body, key));
    ok(await send(buyer));
    ok(await send(buyer));
    expect(ok(await send(buyer, body, key)).order_id).toBe(first.order_id);
    expect(ok(await send(buyer, body, randomUUID())).order_id).toBe(first.order_id);
    expect(await orderCount(buyer)).toBe(3);
  });

  it('answers a repeated request with the earlier order at the hourly limit', async () => {
    const buyer = await customer();
    await placeAndCancel(buyer, 9);
    const body = checkout();
    const key = randomUUID();
    const tenth = ok(await send(buyer, body, key));
    expect(ok(await send(buyer, body, key)).order_id).toBe(tenth.order_id);
    expect(ok(await send(buyer, body, randomUUID())).order_id).toBe(tenth.order_id);
    expect(refused(await send(buyer))).toEqual(RATE_LIMIT);
  });

  it('does not keep a refusal under its key: the same request succeeds once a slot is free', async () => {
    const buyer = await customer();
    const first = ok(await send(buyer));
    ok(await send(buyer));
    ok(await send(buyer));
    const body = checkout();
    const key = randomUUID();
    expect(refused(await send(buyer, body, key))).toEqual(OPEN_LIMIT);
    await cancel(buyer, first);
    ok(await send(buyer, body, key));
  });
});
