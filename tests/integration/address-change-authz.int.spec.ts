import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { NotificationRuntime } from '../../apps/backend/src/notifications/notification-runtime';
import { eventually } from './support/async-helpers';
import { ApiResponse, AuthApp, dataOf, rowLockWaitersRunning, sessionIdOfToken, startAuthApp } from './support/auth-fixtures';
import { cleanupOrders, codeOf, Customer, Dish, Json, newCustomer, newDish, newShipper, openAllWeek, PRIVACY, Shipper, TERMS } from './support/m10-fixtures';
import { m14RouteAnswer } from './support/m14-fake-route';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';

type Verb = 'GET' | 'POST' | 'PUT';

interface Request {
  readonly method: Verb;
  readonly path: string;
  readonly body?: unknown;
  readonly status: number;
}

type Prepare = (customer: Customer) => Promise<Request>;

describe('Address change and customer delivery authorization (#591 #593)', () => {
  let app: AuthApp;
  let router: http.Server;
  let shop: ShopOwner;
  let otherShop: ShopOwner;
  let dish: Dish;
  let addedPolicy = false;
  const customers: Customer[] = [];
  const drivers: string[] = [];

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
    dish = await newDish(app, shop.token, 'Phở bò', 45_000);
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
    try {
      const runtime = app.running.app.get(NotificationRuntime);
      for (let pass = 0; pass < 200 && (await runtime.dispatcher.dispatchOnce()).claimed > 0; pass += 1) {
        continue;
      }
      await cleanupCourierDeliveries();
      const customerIds = customers.map((c) => c.userId);
      await cleanupOrders(app, { shopIds: [shop.shopId, otherShop.shopId], customerIds, drivers, userIds: [...customerIds, shop.userId, otherShop.userId], policyAdded: addedPolicy });
    } finally {
      await app.close();
      await new Promise<void>((resolve) => router.close(() => resolve()));
    }
  });

  async function cleanupCourierDeliveries(): Promise<void> {
    const ids = (await app.pool.query<{ delivery_id: string }>(`SELECT delivery_id FROM app.deliveries WHERE source = 'CUSTOMER' AND requested_by = ANY($1::uuid[])`, [customers.map((c) => c.userId)])).rows.map((r) => r.delivery_id);
    const tables = ['delivery_tracking_links', 'address_change_requests', 'wallet_ledger_entries', 'wallet_holds', 'delivery_incidents', 'delivery_events', 'delivery_assignments', 'deliveries', 'shipping_fee_agreement_events', 'shipping_fee_agreements'];
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      const wallets = 'SELECT wallet_id FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])';
      await client.query(`DELETE FROM app.wallet_ledger_entries WHERE wallet_id IN (${wallets})`, [drivers]);
      await client.query(`DELETE FROM app.wallet_holds WHERE wallet_id IN (${wallets})`, [drivers]);
      for (const table of ['notification_offer_rounds', 'notification_reminders', 'address_change_requests', 'delivery_tracking_links', 'delivery_incidents', 'delivery_events', 'delivery_assignments']) {
        await client.query(`DELETE FROM app.${table} WHERE delivery_id = ANY($1::uuid[])`, [ids]);
      }
      await client.query('DELETE FROM app.shipping_fee_agreement_events WHERE agreement_id IN (SELECT agreement_id FROM app.shipping_fee_agreements WHERE delivery_id = ANY($1::uuid[]))', [ids]);
      await client.query('DELETE FROM app.shipping_fee_agreements WHERE delivery_id = ANY($1::uuid[])', [ids]);
      await client.query('DELETE FROM app.deliveries WHERE delivery_id = ANY($1::uuid[])', [ids]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  const call = (token: string, method: Verb, path: string, body?: unknown, key: string = randomUUID()): Promise<ApiResponse> =>
    app.call(method, path, { bearer: token, ...(method !== 'GET' ? { headers: { 'idempotency-key': key } } : {}), ...(body === undefined ? {} : { body }) });
  const ok = (response: ApiResponse, status = 200): Json => {
    expect([response.status, response.text.slice(0, 300)]).toEqual([status, response.text.slice(0, 300)]);
    return dataOf(response) as Json;
  };
  const refused = (response: ApiResponse): { status: number; code: string | undefined } => ({ status: response.status, code: codeOf(response) });
  const NOT_FOUND = { status: 404, code: 'ORDER_NOT_FOUND' };
  const REVOKED = { status: 401, code: 'SESSION_REVOKED' };

  async function customer(): Promise<Customer> {
    const created = await newCustomer(app);
    customers.push(created);
    return created;
  }
  const shipper = (): Promise<Shipper> => newShipper(app, drivers, 100_000);

  const ADDRESS = { address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội', lat: 21.0, lng: 105.82 };
  const changeBody = (version: unknown): Json => ({ expected_version: version, recipient_name: 'Người nhận mới', recipient_phone: '0991234567', address_text: 'Địa chỉ mới', lat: ADDRESS.lat, lng: ADDRESS.lng });

  async function placedOrder(c: Customer): Promise<Json> {
    const draft = { shop_id: shop.shopId, lines: [{ item_id: dish.itemId, quantity: 1 }], recipient_name: 'Người nhận', recipient_phone: '0912345678', address: ADDRESS };
    const fee = ok(await call(c.token, 'POST', '/customers/me/orders/preview', draft)).fee as Json;
    return ok(
      await call(c.token, 'POST', '/customers/me/orders', {
        ...draft,
        client_ref: randomUUID(),
        lines: [{ item_id: dish.itemId, quantity: 1, unit_price_vnd: dish.price }],
        items_total_vnd: dish.price,
        expected_quote: { status: fee.status, distance_m: fee.distance_m, fee_vnd: fee.fee_vnd, reason: fee.reason, policy_version: fee.policy_version, snapshot: fee.snapshot },
      }),
      201,
    );
  }
  const confirmedOrder = async (c: Customer): Promise<Json> => {
    const order = await placedOrder(c);
    return ok(await call(shop.token, 'POST', `/shop/me/orders/${order.order_id}/confirm`, { expected_version: order.version }));
  };
  const requestOrderChange = async (c: Customer, order: Json): Promise<Json> =>
    ok(await call(c.token, 'POST', `/customers/me/orders/${order.order_id}/address-change-request`, changeBody(order.version))).address_change_request as Json;
  const decidePath = (orderId: unknown): string => `/shop/me/orders/${String(orderId)}/address-change-request/decide`;
  const changeStatuses = async (orderId: unknown): Promise<string[]> =>
    (await app.pool.query<{ status: string }>('SELECT status FROM app.address_change_requests WHERE order_id = $1::uuid', [orderId])).rows.map((r) => r.status);

  describe('the Shop decision endpoint (#591)', () => {
    it('refuses the SHIP app, even the Shipper holding the delivery, who decides on the Shipper endpoint', async () => {
      const c = await customer();
      const s = await shipper();
      const order = await confirmedOrder(c);
      const called = ok(await call(shop.token, 'POST', `/shop/me/orders/${order.order_id}/call-shipper`, { expected_version: order.version }), 201);
      const deliveryId = String((called.delivery as Json).delivery_id);
      ok(await call(s.token, 'POST', `/driver/deliveries/${deliveryId}/accept`, {}));
      const current = ok(await call(c.token, 'GET', `/customers/me/orders/${order.order_id}`));
      const change = await requestOrderChange(c, current);
      const body = { accept: true, expected_version: change.version };
      const key = randomUUID();
      const forbidden = { status: 403, code: 'ROLE_NOT_AVAILABLE' };
      expect(refused(await call(s.token, 'POST', decidePath(order.order_id), body, key))).toEqual(forbidden);
      expect(refused(await call(s.token, 'POST', decidePath(order.order_id), body, key))).toEqual(forbidden);
      expect(await changeStatuses(order.order_id)).toEqual(['PENDING']);
      expect(refused(await call(s.token, 'POST', `/driver/deliveries/${deliveryId}/address-change-request/decide`, { ...body, change_request_id: randomUUID() }))).toEqual({ status: 409, code: 'VERSION_CONFLICT' });
      expect(refused(await call(c.token, 'POST', `/customers/me/deliveries/${deliveryId}/address-change-request/cancel`, { expected_version: change.version, change_request_id: randomUUID() }))).toEqual({ status: 409, code: 'VERSION_CONFLICT' });
      expect(await changeStatuses(order.order_id)).toEqual(['PENDING']);
      const decided = ok(await call(s.token, 'POST', `/driver/deliveries/${deliveryId}/address-change-request/decide`, { ...body, change_request_id: change.change_request_id }));
      expect((decided.address_change_request as Json).status).toBe('ACCEPTED');
    });

    it('lets the Shop that owns the order decide, and replays the saved answer', async () => {
      const c = await customer();
      const order = await confirmedOrder(c);
      const change = await requestOrderChange(c, order);
      const body = { accept: true, expected_version: change.version };
      const key = randomUUID();
      const first = ok(await call(shop.token, 'POST', decidePath(order.order_id), body, key));
      expect((first.address_change_request as Json).status).toBe('ACCEPTED');
      const replay = ok(await call(shop.token, 'POST', decidePath(order.order_id), body, key));
      expect(replay.order_id).toBe(order.order_id);
      expect(await changeStatuses(order.order_id)).toEqual(['ACCEPTED']);
    });

    it('answers another Shop ORDER_NOT_FOUND for a new order, while the owner learns it is not confirmed', async () => {
      const order = await placedOrder(await customer());
      const body = { accept: true, expected_version: 1 };
      expect(refused(await call(otherShop.token, 'POST', decidePath(order.order_id), body))).toEqual(NOT_FOUND);
      expect(refused(await call(shop.token, 'POST', decidePath(order.order_id), body))).toEqual({ status: 409, code: 'ORDER_NOT_CONFIRMED' });
    });

    it('answers another Shop ORDER_NOT_FOUND for a PREPARING order with a waiting change, which stays waiting', async () => {
      const c = await customer();
      const order = await confirmedOrder(c);
      const change = await requestOrderChange(c, order);
      expect(refused(await call(otherShop.token, 'POST', decidePath(order.order_id), { accept: true, expected_version: change.version }))).toEqual(NOT_FOUND);
      expect(await changeStatuses(order.order_id)).toEqual(['PENDING']);
    });

    it.each(['reject', 'cancel'])('answers another Shop ORDER_NOT_FOUND for an order ended by %s, while the owner sees the state conflict', async (ending) => {
      const c = await customer();
      const order = ending === 'reject' ? await placedOrder(c) : await confirmedOrder(c);
      ok(await call(shop.token, 'POST', `/shop/me/orders/${order.order_id}/${ending}`, { expected_version: order.version, reason: 'Hết món' }));
      const body = { accept: true, expected_version: 1 };
      expect(refused(await call(otherShop.token, 'POST', decidePath(order.order_id), body))).toEqual(NOT_FOUND);
      expect(refused(await call(shop.token, 'POST', decidePath(order.order_id), body))).toEqual({ status: 409, code: 'ORDER_STATE_CONFLICT' });
    });
  });

  async function courierDelivery(c: Customer): Promise<Json> {
    return ok(
      await call(c.token, 'POST', '/customers/me/deliveries', courierBody()),
      201,
    );
  }
  function courierBody(): Json {
    return {
      recipient_name: 'Người nhận',
      recipient_phone: '0912345678',
      pickup_address_text: '123 Đường Láng, Hà Nội',
      pickup_lat: 21.0005,
      pickup_lng: 105.8005,
      dropoff_address_text: ADDRESS.address_text,
      dropoff_lat: ADDRESS.lat,
      dropoff_lng: ADDRESS.lng,
      goods_description: 'Tài liệu',
      agreed_fee: { amount_vnd: 25000 },
    };
  }
  const deliveryPath = (delivery: Json, tail = ''): string => `/customers/me/deliveries/${String(delivery.delivery_id)}${tail}`;

  const writes: ReadonlyArray<[string, Prepare]> = [
    ['create delivery', async () => ({ method: 'POST', path: '/customers/me/deliveries', body: courierBody(), status: 201 })],
    ['cancel delivery', async (c) => {
      const d = await courierDelivery(c);
      return { method: 'POST', path: deliveryPath(d, '/cancel'), body: { reason: 'Đổi ý', expected_version: d.version }, status: 200 };
    }],
    ['create tracking link', async (c) => ({ method: 'POST', path: deliveryPath(await courierDelivery(c), '/tracking-link'), status: 201 })],
    ['request delivery address change', async (c) => {
      const d = await courierDelivery(c);
      return { method: 'POST', path: deliveryPath(d, '/address-change-request'), body: changeBody(d.version), status: 200 };
    }],
    ['cancel delivery address change', async (c) => {
      const s = await shipper();
      const d = await courierDelivery(c);
      const accepted = ok(await call(s.token, 'POST', `/driver/deliveries/${String(d.delivery_id)}/accept`, {}));
      const change = ok(await call(c.token, 'POST', deliveryPath(d, '/address-change-request'), changeBody(accepted.version))).address_change_request as Json;
      return { method: 'POST', path: deliveryPath(d, '/address-change-request/cancel'), body: { expected_version: change.version }, status: 200 };
    }],
    ['request order address change', async (c) => {
      const order = await confirmedOrder(c);
      return { method: 'POST', path: `/customers/me/orders/${order.order_id}/address-change-request`, body: changeBody(order.version), status: 200 };
    }],
    ['cancel order address change', async (c) => {
      const order = await confirmedOrder(c);
      const change = await requestOrderChange(c, order);
      return { method: 'POST', path: `/customers/me/orders/${order.order_id}/address-change-request/cancel`, body: { expected_version: change.version }, status: 200 };
    }],
  ];

  async function writtenBy(c: Customer): Promise<unknown> {
    const rows = async (sql: string): Promise<unknown[]> => (await app.pool.query(sql, [c.userId])).rows;
    return {
      deliveries: await rows('SELECT delivery_id, version, state FROM app.deliveries WHERE requested_by = $1::uuid ORDER BY delivery_id'),
      orders: await rows('SELECT order_id, version, status FROM app.orders WHERE customer_user_id = $1::uuid ORDER BY order_id'),
      changes: await rows('SELECT change_request_id, status, version FROM app.address_change_requests WHERE requested_by = $1::uuid ORDER BY change_request_id'),
      links: await rows('SELECT l.tracking_id FROM app.delivery_tracking_links l JOIN app.deliveries d ON d.delivery_id = l.delivery_id WHERE d.requested_by = $1::uuid ORDER BY l.tracking_id'),
    };
  }

  async function revokedAfterTheGuard(c: Customer, send: () => Promise<ApiResponse>): Promise<ApiResponse> {
    const sessionId = await sessionIdOfToken(app.pool, c.token);
    const blocker = await app.pool.connect();
    let pending: Promise<ApiResponse> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM app.users WHERE user_id = $1::uuid FOR UPDATE', [c.userId]);
      pending = send();
      await eventually(async () => (await rowLockWaitersRunning(app.pool, '%FROM app.users WHERE user_id%FOR %')) > 0, 'the service waits for the customer row');
      await blocker.query('UPDATE app.sessions SET revoked_at = clock_timestamp() WHERE session_id = $1::uuid', [sessionId]);
      await blocker.query('COMMIT');
    } catch (error) {
      await blocker.query('ROLLBACK').catch(() => undefined);
      await pending?.catch(() => undefined);
      throw error;
    } finally {
      blocker.release();
    }
    return pending;
  }

  describe('customer writes and a revoked session (#593)', () => {
    it.each(writes)('%s: refuses the first run when the session is revoked after the guard, and writes nothing', async (_name, prepare) => {
      const c = await customer();
      const request = await prepare(c);
      const before = await writtenBy(c);
      const key = randomUUID();
      const send = () => call(c.token, request.method, request.path, request.body, key);
      expect(refused(await revokedAfterTheGuard(c, send))).toEqual(REVOKED);
      expect(refused(await send())).toEqual(REVOKED);
      expect(await writtenBy(c)).toEqual(before);
    });

    it.each(writes)('%s: works for a FOOD customer and refuses the replay once the session is revoked', async (_name, prepare) => {
      const c = await customer();
      const request = await prepare(c);
      const key = randomUUID();
      const send = () => call(c.token, request.method, request.path, request.body, key);
      ok(await send(), request.status);
      const after = await writtenBy(c);
      ok(await send(), request.status);
      expect(await writtenBy(c)).toEqual(after);
      expect(refused(await revokedAfterTheGuard(c, send))).toEqual(REVOKED);
      expect(refused(await send())).toEqual(REVOKED);
      expect(await writtenBy(c)).toEqual(after);
    });
  });

  const direct: ReadonlyArray<[string, Verb, string, unknown]> = [
    ['list deliveries', 'GET', '', undefined],
    ['read delivery', 'GET', '/:id', undefined],
    ['read tracking link', 'GET', '/:id/tracking-link', undefined],
    ['toggle tracking location', 'POST', '/:id/tracking-link/toggle-location', { share_location: true }],
    ['revoke tracking link', 'POST', '/:id/tracking-link/revoke', undefined],
  ];

  describe('customer reads and tracking changes and a revoked session (#593)', () => {
    it.each(direct)('%s: works for a FOOD customer and is refused when the session is revoked after the guard', async (_name, method, tail, body) => {
      const c = await customer();
      const d = await courierDelivery(c);
      ok(await call(c.token, 'POST', deliveryPath(d, '/tracking-link')), 201);
      const path = `/customers/me/deliveries${tail.replace(':id', String(d.delivery_id))}`;
      const send = () => call(c.token, method, path, body);
      ok(await send());
      expect(refused(await revokedAfterTheGuard(c, send))).toEqual(REVOKED);
    });
  });
});
