import { m14RouteAnswer } from './support/m14-fake-route';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { NotificationRuntime } from '../../apps/backend/src/notifications/notification-runtime';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { DeliverySweeper } from '../../apps/backend/src/orders-delivery/delivery/delivery-sweeper';
import { OrderRecorder } from '../../apps/backend/src/orders-delivery/orders/order-recorder';
import { OrderRepository } from '../../apps/backend/src/orders-delivery/orders/order-repository';
import { OrderSweeper } from '../../apps/backend/src/orders-delivery/orders/order-sweeper';
import { APP_LOGGER } from '../../apps/backend/src/platform/logging/logging.module';
import { JsonLogger } from '../../apps/backend/src/platform/logging/json-logger';
import { AdminApp, adminData, startAdminApp } from './support/admin-fixtures';
import { AuthApp, countRows, dataOf, startAuthApp } from './support/auth-fixtures';
import { ageDelivery, cleanupOrders, Customer, Dish, Json, newCustomer, newDish, openAllWeek, PRIVACY, TERMS } from './support/m10-fixtures';
import { ActivatedAdmin, activatedAdmin, getAs, Login, permission, postAs, purgeGrants, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';
import { liftOrderPlacementLimits } from './support/order-limits';

liftOrderPlacementLimits();

const tag = randomBytes(3).toString('hex').toUpperCase();
const KIND = 'ORDER_AWAITING_DISPATCH';

interface Timing {
  readonly confirmedAgo: number;
  readonly scheduledIn?: number;
}

describe('OD-6 — a confirmed order with no shipper call: remind the shop, then the Admin queue', () => {
  let app: AuthApp;
  let admin: AdminApp;
  let router: http.Server;
  let system: SystemSession;
  let shopViewer: ActivatedAdmin;
  let outsider: ActivatedAdmin;
  let shop: ShopOwner;
  let customer: Customer;
  let stranger: Customer;
  let dish: Dish;
  let policyVersion = 1;
  let addedPolicy = false;

  beforeAll(async () => {
    router = http.createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(2.5, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
    app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } }, overrides: [{ provide: M14_ROUTING, useValue: { origin, timeoutMs: 3000 } }] });
    admin = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(admin);
    shopViewer = await activatedAdmin(admin, system, [permission('SHOP')], `Xem quán ${tag}`);
    outsider = await activatedAdmin(admin, system, [permission('CUSTOMER')], `Xem khách ${tag}`);
    shop = await createShopOwner(app);
    await openAllWeek(app, shop.shopId);
    customer = await newCustomer(app, 'Khách chờ gọi shipper');
    stranger = await newCustomer(app, 'Khách khác');
    dish = await newDish(app, shop.token, 'Phở chờ', 45_000);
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

  afterEach(async () => {
    jest.restoreAllMocks();
    await sweep();
  });

  afterAll(async () => {
    for (let pass = 0; pass < 200 && (await app.running.app.get(NotificationRuntime).dispatcher.dispatchOnce()).claimed > 0; pass += 1) {
    }
    await cleanupOrders(app, { shopIds: [shop.shopId], customerIds: [customer.userId, stranger.userId], drivers: [], userIds: [customer.userId, stranger.userId, shop.userId], policyAdded: addedPolicy });
    await purgeGrants(admin.pool);
    await app.close();
    await admin.close();
    await new Promise<void>((resolve) => router.close(() => resolve()));
  });

  const provider = <T>(token: unknown): T => app.running.app.get(token as never, { strict: false }) as T;
  const sweep = (): Promise<unknown> => provider<OrderSweeper>(OrderSweeper).sweep();

  async function asShop(path: string, body: unknown, expected = 200): Promise<Json> {
    const response = await app.call('POST', path, { bearer: shop.token, headers: { 'idempotency-key': randomUUID() }, body });
    expect([response.status, response.text.slice(0, 300)]).toEqual([expected, response.text.slice(0, 300)]);
    return dataOf(response) as Json;
  }

  async function shift(id: string, timing: Timing): Promise<void> {
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER orders_guard');
      await client.query(
        `UPDATE app.orders SET
           confirmed_at = clock_timestamp() - ($2::int * interval '1 minute'),
           created_at = LEAST(created_at, clock_timestamp() - (($2::int + 1) * interval '1 minute')),
           scheduled_for = CASE WHEN $3::int IS NULL THEN scheduled_for ELSE clock_timestamp() + ($3::int * interval '1 minute') END
         WHERE order_id = $1::uuid`,
        [id, timing.confirmedAgo, timing.scheduledIn ?? null],
      );
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER orders_guard');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function confirmedOrder(timing: Timing): Promise<string> {
    const placed = await app.call('POST', '/customers/me/orders', {
      bearer: customer.token,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        client_ref: randomUUID(),
        shop_id: shop.shopId,
        lines: [{ item_id: dish.itemId, quantity: 1, unit_price_vnd: dish.price }],
        items_total_vnd: dish.price,
        recipient_name: 'Người nhận',
        recipient_phone: '0912345678',
        address: { address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội', lat: 21.0, lng: 105.82 },
        expected_quote: { status: 'PRICED', distance_m: 2500, fee_vnd: 10_000, reason: null, policy_version: policyVersion, snapshot: '21,105.8>21,105.82' },
        ...(timing.scheduledIn === undefined ? {} : { scheduled_for: new Date(Date.now() + 120 * 60_000).toISOString() }),
      },
    });
    expect([placed.status, placed.text.slice(0, 300)]).toEqual([201, placed.text.slice(0, 300)]);
    const id = String((dataOf(placed) as Json).order_id);
    await asShop(`/shop/me/orders/${id}/confirm`, { expected_version: 1 });
    await shift(id, timing);
    return id;
  }

  const versionOf = async (id: string): Promise<number> => Number((await app.pool.query('SELECT version FROM app.orders WHERE order_id = $1::uuid', [id])).rows[0].version);
  const reminders = (id: string): Promise<number> => countRows(app.pool, `SELECT 1 FROM app.order_events WHERE order_id = $1::uuid AND type = 'order.dispatch_reminder'`, [id]);
  const callShipper = async (id: string): Promise<Json> => (await asShop(`/shop/me/orders/${id}/call-shipper`, { expected_version: await versionOf(id) }, 201)).delivery as Json;

  const customerCancel = (id: string, version: number, key: string = randomUUID(), reason?: string, who: Customer = customer) =>
    app.call('POST', `/customers/me/orders/${id}/cancel`, { bearer: who.token, headers: { 'idempotency-key': key }, body: { expected_version: version, ...(reason === undefined ? {} : { reason }) } });
  const canCancel = async (id: string): Promise<boolean> => ((dataOf(await app.call('GET', `/customers/me/orders/${id}`, { bearer: customer.token })) as Json).can as Json).cancel === true;
  const cancelEvents = (id: string): Promise<number> => countRows(app.pool, `SELECT 1 FROM app.order_events WHERE order_id = $1::uuid AND type = 'order.cancelled_by_customer'`, [id]);

  async function queue(who: Login = systemLoginOf(system)): Promise<Json> {
    const response = await getAs(admin, who, `/overview/action-queue?kind=${KIND}`);
    expect([response.status, response.text.slice(0, 300)]).toEqual([200, response.text.slice(0, 300)]);
    return adminData(response) as Json;
  }
  const queued = async (id: string): Promise<Json | undefined> => ((await queue()).items as Json[]).find((item) => item.detail.order_id === id);

  it('a normal order: nothing at 19 minutes, one reminder at 20 however often the sweeper runs; not in the queue at 39, in it at 40', async () => {
    const early = await confirmedOrder({ confirmedAgo: 19 });
    const due = await confirmedOrder({ confirmedAgo: 20 });
    const waiting = await confirmedOrder({ confirmedAgo: 39 });
    const escalated = await confirmedOrder({ confirmedAgo: 40 });
    const version = await versionOf(due);

    await sweep();
    await sweep();
    await sweep();

    expect([await reminders(early), await reminders(due), await reminders(waiting), await reminders(escalated)]).toEqual([0, 1, 1, 1]);
    expect(await versionOf(due)).toBe(version);
    expect(await queued(early)).toBeUndefined();
    expect(await queued(waiting)).toBeUndefined();
    const item = (await queued(escalated)) as Json;
    const code = String((await app.pool.query('SELECT code FROM app.orders WHERE order_id = $1::uuid', [escalated])).rows[0].code);
    expect(item).toMatchObject({ kind: KIND, code, status: 'PREPARING', reason: 'Quán đã xác nhận nhưng chưa gọi shipper', waiting_on: 'SHOP', action: 'VIEW', overdue: null, link: { area: 'orders', query: { id: escalated } } });
    expect(item.age_seconds).toBeGreaterThanOrEqual(40 * 60);
    expect((await app.pool.query('SELECT status FROM app.orders WHERE order_id = $1::uuid', [escalated])).rows[0].status).toBe('PREPARING');
  });

  it('a scheduled order confirmed hours ahead counts from 30 minutes before the wanted time, not from the confirmation', async () => {
    const id = await confirmedOrder({ confirmedAgo: 300, scheduledIn: 35 });
    await sweep();
    expect(await reminders(id)).toBe(0);
    expect(await queued(id)).toBeUndefined();

    await shift(id, { confirmedAgo: 300, scheduledIn: 11 });
    await sweep();
    expect(await reminders(id)).toBe(0);

    await shift(id, { confirmedAgo: 300, scheduledIn: 10 });
    await sweep();
    expect(await reminders(id)).toBe(1);

    await shift(id, { confirmedAgo: 300, scheduledIn: -9 });
    expect(await queued(id)).toBeUndefined();

    await shift(id, { confirmedAgo: 300, scheduledIn: -10 });
    expect(await queued(id)).toBeDefined();
  });

  it('a scheduled order confirmed after that point counts from the confirmation', async () => {
    const early = await confirmedOrder({ confirmedAgo: 19, scheduledIn: 5 });
    const due = await confirmedOrder({ confirmedAgo: 20, scheduledIn: 5 });
    const waiting = await confirmedOrder({ confirmedAgo: 39, scheduledIn: -20 });
    const escalated = await confirmedOrder({ confirmedAgo: 40, scheduledIn: -20 });
    await sweep();
    expect([await reminders(early), await reminders(due)]).toEqual([0, 1]);
    expect(await queued(waiting)).toBeUndefined();
    expect(await queued(escalated)).toBeDefined();
  });

  it('a scheduled order more than 15 minutes past the wanted time is still reminded and queued', async () => {
    const id = await confirmedOrder({ confirmedAgo: 300, scheduledIn: -30 });
    await sweep();
    expect(await reminders(id)).toBe(1);
    expect(await queued(id)).toBeDefined();
  });

  it('a second sweeper running while the first is mid-batch does not remind an order twice', async () => {
    const first = await confirmedOrder({ confirmedAgo: 30 });
    const second = await confirmedOrder({ confirmedAgo: 25 });
    const recorder = provider<OrderRecorder>(OrderRecorder);
    const record = recorder.record.bind(recorder);
    let reached: () => void = () => undefined;
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let paused = false;
    jest.spyOn(recorder, 'record').mockImplementation(async (context, change) => {
      if (change.type === 'dispatch_reminder' && change.order.orderId === first && !paused) {
        paused = true;
        reached();
        await resumed;
      }
      return record(context, change);
    });
    const running = sweep();
    await holding;
    await sweep();
    expect([await reminders(first), await reminders(second)]).toEqual([0, 1]);
    release();
    await running;
    expect([await reminders(first), await reminders(second)]).toEqual([1, 1]);

    jest.restoreAllMocks();
    const more = [await confirmedOrder({ confirmedAgo: 30 }), await confirmedOrder({ confirmedAgo: 30 }), await confirmedOrder({ confirmedAgo: 30 })];
    await Promise.all([sweep(), sweep()]);
    for (const id of more) expect(await reminders(id)).toBe(1);
  });

  it('an order that gets a shipper call after it was picked for the batch is not reminded', async () => {
    const first = await confirmedOrder({ confirmedAgo: 30 });
    const second = await confirmedOrder({ confirmedAgo: 25 });
    const recorder = provider<OrderRecorder>(OrderRecorder);
    const record = recorder.record.bind(recorder);
    let called = false;
    jest.spyOn(recorder, 'record').mockImplementation(async (context, change) => {
      if (change.type === 'dispatch_reminder' && change.order.orderId === first && !called) {
        called = true;
        await callShipper(second);
      }
      return record(context, change);
    });
    await sweep();
    expect(called).toBe(true);
    expect([await reminders(first), await reminders(second)]).toEqual([1, 0]);
  });

  it('calling a shipper at minute 25 ends the reminders and keeps the order out of the queue', async () => {
    const fresh = await confirmedOrder({ confirmedAgo: 25 });
    const reminded = await confirmedOrder({ confirmedAgo: 45 });
    await callShipper(fresh);
    await sweep();
    expect(await reminders(fresh)).toBe(0);
    expect(await queued(reminded)).toBeDefined();

    await callShipper(reminded);
    await shift(fresh, { confirmedAgo: 45 });
    await sweep();
    expect([await reminders(fresh), await reminders(reminded)]).toEqual([0, 1]);
    expect(await queued(fresh)).toBeUndefined();
    expect(await queued(reminded)).toBeUndefined();
  });

  it('an order cancelled by the shop or by an Admin leaves the queue; the customer cannot cancel before minute 40', async () => {
    const byShop = await confirmedOrder({ confirmedAgo: 30 });
    const byAdmin = await confirmedOrder({ confirmedAgo: 30 });
    const kept = await confirmedOrder({ confirmedAgo: 45 });
    const young = await confirmedOrder({ confirmedAgo: 39 });
    await sweep();

    const refused = await customerCancel(young, await versionOf(young));
    expect(refused.status).toBe(409);
    expect(await canCancel(young)).toBe(false);
    await asShop(`/shop/me/orders/${byShop}/cancel`, { expected_version: await versionOf(byShop), reason: 'Hết món' });
    const cancelled = await postAs(admin, systemLoginOf(system), `/orders/${byAdmin}/actions/cancel-order`, { expected_version: await versionOf(byAdmin), reason: 'Quán không phản hồi' });
    expect(cancelled.status).toBe(200);

    await shift(byShop, { confirmedAgo: 45 });
    await shift(byAdmin, { confirmedAgo: 45 });
    expect(await queued(byShop)).toBeUndefined();
    expect(await queued(byAdmin)).toBeUndefined();
    expect(await queued(kept)).toBeDefined();
  });

  it('from minute 40 the customer cancels with a clear note, the order leaves the Admin queue, and a retry with the same key writes one event', async () => {
    const id = await confirmedOrder({ confirmedAgo: 41 });
    await sweep();
    expect(await queued(id)).toBeDefined();
    expect(await canCancel(id)).toBe(true);
    const version = await versionOf(id);
    const key = randomUUID();
    const first = await customerCancel(id, version, key);
    const again = await customerCancel(id, version, key);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(await cancelEvents(id)).toBe(1);
    const row = (await app.pool.query('SELECT status, end_reason FROM app.orders WHERE order_id = $1::uuid', [id])).rows[0];
    expect(row).toEqual({ status: 'CANCELLED_BY_CUSTOMER', end_reason: 'Quán chưa gọi shipper quá 40 phút' });
    const note = (await app.pool.query(`SELECT note FROM app.order_events WHERE order_id = $1::uuid AND type = 'order.cancelled_by_customer'`, [id])).rows[0].note;
    expect(note).toBe('Quán chưa gọi shipper quá 40 phút');
    expect(await queued(id)).toBeUndefined();
    expect(await canCancel(id)).toBe(false);
    expect((await customerCancel(id, await versionOf(id))).status).toBe(409);
  });

  it('a scheduled order is blocked until the same mark the Admin queue uses', async () => {
    const id = await confirmedOrder({ confirmedAgo: 300, scheduledIn: 35 });
    expect((await customerCancel(id, await versionOf(id))).status).toBe(409);
    await shift(id, { confirmedAgo: 300, scheduledIn: -9 });
    expect(await canCancel(id)).toBe(false);
    expect((await customerCancel(id, await versionOf(id))).status).toBe(409);
    await shift(id, { confirmedAgo: 300, scheduledIn: -10 });
    expect(await canCancel(id)).toBe(true);
    expect((await customerCancel(id, await versionOf(id))).status).toBe(200);
  });

  it('an order that already has a delivery, live, stopped or withdrawn a moment ago, cannot be cancelled by the customer', async () => {
    const live = await confirmedOrder({ confirmedAgo: 45 });
    const stopped = await confirmedOrder({ confirmedAgo: 45 });
    const withdrawn = await confirmedOrder({ confirmedAgo: 45 });
    await callShipper(live);
    const searching = await callShipper(stopped);
    await ageDelivery(app, String(searching.delivery_id), 31);
    await app.running.app.get(DeliverySweeper).sweep();
    const call = await callShipper(withdrawn);
    await asShop(`/shop/me/deliveries/${String(call.delivery_id)}/cancel`, { reason: 'Đổi ý', expected_version: call.version });
    const states = await app.pool.query('SELECT order_id::text AS order_id, state FROM app.deliveries WHERE order_id = ANY($1::uuid[])', [[live, stopped, withdrawn]]);
    expect(Object.fromEntries(states.rows.map((row) => [row.order_id, row.state]))).toMatchObject({ [stopped]: 'search_stopped', [withdrawn]: 'cancelled_by_merchant' });
    await shift(stopped, { confirmedAgo: 45 });
    await shift(withdrawn, { confirmedAgo: 45 });
    for (const id of [live, stopped, withdrawn]) {
      expect(await canCancel(id)).toBe(false);
      expect((await customerCancel(id, await versionOf(id))).status).toBe(409);
      expect((await app.pool.query('SELECT status FROM app.orders WHERE order_id = $1::uuid', [id])).rows[0].status).toBe('PREPARING');
    }
  });

  it('another customer cannot cancel an overdue order and sees it as not found', async () => {
    const id = await confirmedOrder({ confirmedAgo: 45 });
    expect((await customerCancel(id, await versionOf(id), randomUUID(), undefined, stranger)).status).toBe(404);
    expect((await app.pool.query('SELECT status FROM app.orders WHERE order_id = $1::uuid', [id])).rows[0].status).toBe('PREPARING');
  });

  async function raceOrder(id: string, firstInLine: 'cancel' | 'call'): Promise<{ cancel: { status: number }; call: { status: number } }> {
    const version = await versionOf(id);
    const cancelling = (): Promise<{ status: number }> => customerCancel(id, version);
    const calling = (): Promise<{ status: number }> => app.call('POST', `/shop/me/orders/${id}/call-shipper`, { bearer: shop.token, headers: { 'idempotency-key': randomUUID() }, body: { expected_version: version } });
    const waiting = async (holderXid: string, count: number): Promise<void> => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        const rows = await app.pool.query<{ waiters: number }>(
          `SELECT count(*)::int AS waiters FROM pg_locks WHERE NOT granted AND ((locktype = 'transactionid' AND transactionid::text = $1) OR (locktype = 'tuple' AND relation = 'app.orders'::regclass))`,
          [holderXid],
        );
        if (rows.rows[0].waiters >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`no ${String(count)} requests waiting for the order lock`);
    };
    const holder = await app.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM app.orders WHERE order_id = $1::uuid FOR UPDATE', [id]);
      const holderXid = String((await holder.query(`SELECT transactionid::text AS xid FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'transactionid' AND mode = 'ExclusiveLock'`)).rows[0].xid);
      const first = firstInLine === 'cancel' ? cancelling() : calling();
      await waiting(holderXid, 1);
      const second = firstInLine === 'cancel' ? calling() : cancelling();
      await waiting(holderXid, 2);
      await holder.query('COMMIT');
      const [one, two] = await Promise.all([first, second]);
      return firstInLine === 'cancel' ? { cancel: one, call: two } : { cancel: two, call: one };
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  }

  it('a customer cancel racing the shop calling a shipper has exactly one winner whichever takes the order lock first, and the loser gets 409', async () => {
    for (const firstInLine of ['cancel', 'call', 'cancel', 'call'] as const) {
      const id = await confirmedOrder({ confirmedAgo: 45 });
      const { cancel, call } = await raceOrder(id, firstInLine);
      expect([cancel.status, call.status]).toEqual(firstInLine === 'cancel' ? [200, 409] : [409, 201]);
      const state = (await app.pool.query(`SELECT o.status, (SELECT count(*)::int FROM app.deliveries d WHERE d.order_id = o.order_id) AS deliveries FROM app.orders o WHERE o.order_id = $1::uuid`, [id])).rows[0];
      expect(state).toEqual(firstInLine === 'cancel' ? { status: 'CANCELLED_BY_CUSTOMER', deliveries: 0 } : { status: 'PREPARING', deliveries: 1 });
    }
  });

  it('cancelling ends a pending address change request of the order in the same transaction, and the shop is told the real reason', async () => {
    const id = await confirmedOrder({ confirmedAgo: 45 });
    const requested = await app.call('POST', `/customers/me/orders/${id}/address-change-request`, { bearer: customer.token, headers: { 'idempotency-key': randomUUID() }, body: { expected_version: await versionOf(id), recipient_name: 'Người nhận mới', recipient_phone: '0991234567', address_text: 'Địa chỉ mới', lat: 21.01, lng: 105.83 } });
    expect([requested.status, requested.text.slice(0, 200)]).toEqual([200, requested.text.slice(0, 200)]);
    const statuses = async (): Promise<string[]> => (await app.pool.query<{ status: string }>('SELECT status FROM app.address_change_requests WHERE order_id = $1::uuid', [id])).rows.map((row) => row.status);
    expect(await statuses()).toEqual(['PENDING']);
    const done = await customerCancel(id, await versionOf(id));
    expect(done.status).toBe(200);
    expect(await statuses()).toEqual(['EXPIRED']);
    for (let pass = 0; pass < 200; pass += 1) {
      if ((await app.running.app.get(NotificationRuntime).dispatcher.dispatchOnce()).claimed === 0) break;
    }
    const inbox = await app.pool.query(`SELECT body FROM app.notifications WHERE target_id = $1::uuid AND kind = 'ORDER_CANCELLED_BY_CUSTOMER'`, [id]);
    expect(inbox.rows).toHaveLength(1);
    expect(inbox.rows[0].body).toContain('chưa được gọi shipper quá 40 phút');
    expect(inbox.rows[0].body).not.toContain('trước khi bạn xác nhận');
  });

  it('a failure while cancelling rolls everything back', async () => {
    const id = await confirmedOrder({ confirmedAgo: 45 });
    const recorder = provider<OrderRecorder>(OrderRecorder);
    jest.spyOn(recorder, 'record').mockRejectedValueOnce(new TypeError('boom'));
    const failed = await customerCancel(id, await versionOf(id));
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect((await app.pool.query('SELECT status FROM app.orders WHERE order_id = $1::uuid', [id])).rows[0].status).toBe('PREPARING');
    expect(await cancelEvents(id)).toBe(0);
    jest.restoreAllMocks();
    expect((await customerCancel(id, await versionOf(id))).status).toBe(200);
  });

  async function ageEnded(deliveryId: string, minutes: number): Promise<void> {
    await ageDelivery(app, deliveryId, minutes);
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.deliveries DISABLE TRIGGER deliveries_guard');
      await client.query(`UPDATE app.deliveries SET ended_at = ended_at - make_interval(mins => $2::int), updated_at = updated_at - make_interval(mins => $2::int) WHERE delivery_id = $1::uuid`, [deliveryId, minutes]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.deliveries ENABLE TRIGGER deliveries_guard');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  it('an order with a stopped search is not part of this flow', async () => {
    const stopped = await confirmedOrder({ confirmedAgo: 1 });
    const searching = await callShipper(stopped);
    await ageDelivery(app, String(searching.delivery_id), 31);
    await app.running.app.get(DeliverySweeper).sweep();
    const states = await app.pool.query('SELECT state FROM app.deliveries WHERE order_id = $1::uuid', [stopped]);
    expect(states.rows.map((row) => row.state)).toEqual(['search_stopped']);

    await shift(stopped, { confirmedAgo: 45 });
    await sweep();

    expect(await reminders(stopped)).toBe(0);
    expect(await queued(stopped)).toBeUndefined();
  });

  it('a call the shop cancelled puts the order back in the flow, counting the 40 minutes from the cancel', async () => {
    const withdrawn = await confirmedOrder({ confirmedAgo: 1 });
    const call = await callShipper(withdrawn);
    await asShop(`/shop/me/deliveries/${String(call.delivery_id)}/cancel`, { reason: 'Đổi ý', expected_version: call.version });
    await shift(withdrawn, { confirmedAgo: 300 });
    await sweep();
    expect(await reminders(withdrawn)).toBe(0);
    expect(await queued(withdrawn)).toBeUndefined();
    expect(await canCancel(withdrawn)).toBe(false);

    await ageEnded(String(call.delivery_id), 45);
    await sweep();
    expect(await reminders(withdrawn)).toBe(1);
    expect(await queued(withdrawn)).toBeDefined();
    expect(await canCancel(withdrawn)).toBe(true);
    const cancelled = await customerCancel(withdrawn, await versionOf(withdrawn));
    expect(cancelled.status).toBe(200);
  });

  it('cancelling a stopped search counts the 40 minutes from the cancel, not from the moment the search stopped', async () => {
    const id = await confirmedOrder({ confirmedAgo: 1 });
    const call = await callShipper(id);
    await ageDelivery(app, String(call.delivery_id), 31);
    await app.running.app.get(DeliverySweeper).sweep();
    await ageEnded(String(call.delivery_id), 60);
    await shift(id, { confirmedAgo: 300 });
    const version = Number((await app.pool.query('SELECT version FROM app.deliveries WHERE delivery_id = $1::uuid', [call.delivery_id])).rows[0].version);
    await asShop(`/shop/me/deliveries/${String(call.delivery_id)}/cancel`, { reason: 'Đổi ý', expected_version: version });
    await sweep();
    expect(await reminders(id)).toBe(0);
    expect(await canCancel(id)).toBe(false);
    await ageEnded(String(call.delivery_id), 45);
    await sweep();
    expect(await reminders(id)).toBe(1);
    expect(await canCancel(id)).toBe(true);
  });

  it('a stopped search that was called again and then cancelled no longer blocks the order', async () => {
    const id = await confirmedOrder({ confirmedAgo: 1 });
    const first = await callShipper(id);
    await ageDelivery(app, String(first.delivery_id), 31);
    await app.running.app.get(DeliverySweeper).sweep();
    const second = await asShop(`/shop/me/deliveries/${String(first.delivery_id)}/recall`, {}, 201);
    await asShop(`/shop/me/deliveries/${String(second.delivery_id)}/cancel`, { reason: 'Đổi ý', expected_version: second.version });
    await shift(id, { confirmedAgo: 300 });
    await ageEnded(String(first.delivery_id), 45);
    await ageEnded(String(second.delivery_id), 45);
    await sweep();
    expect(await reminders(id)).toBe(1);
    expect(await canCancel(id)).toBe(true);
  });

  it('only the newest call sets the wait: an older call that was stopped a moment ago does not extend it', async () => {
    const id = await confirmedOrder({ confirmedAgo: 1 });
    const first = await callShipper(id);
    await ageDelivery(app, String(first.delivery_id), 31);
    await app.running.app.get(DeliverySweeper).sweep();
    const second = await asShop(`/shop/me/deliveries/${String(first.delivery_id)}/recall`, {}, 201);
    await asShop(`/shop/me/deliveries/${String(second.delivery_id)}/cancel`, { reason: 'Đổi ý', expected_version: second.version });
    await shift(id, { confirmedAgo: 300 });
    await ageDelivery(app, String(first.delivery_id), 200);
    await ageEnded(String(second.delivery_id), 45);
    await sweep();
    expect(await reminders(id)).toBe(1);
  });

  it('one failing order does not stop the others, is logged once per interval and is reminded once it works again', async () => {
    const bad = await confirmedOrder({ confirmedAgo: 30 });
    const good = await confirmedOrder({ confirmedAgo: 25 });
    const recorder = provider<OrderRecorder>(OrderRecorder);
    const record = recorder.record.bind(recorder);
    const failing = jest.spyOn(recorder, 'record').mockImplementation(async (context, change) => {
      if (change.order.orderId === bad) throw new TypeError('secret 0912345678');
      return record(context, change);
    });
    const log = jest.spyOn(provider<JsonLogger>(APP_LOGGER), 'log');

    await sweep();
    await sweep();

    expect([await reminders(bad), await reminders(good)]).toEqual([0, 1]);
    expect(log.mock.calls.filter((entry) => entry[1] === 'order_dispatch_reminder_failed')).toEqual([['error', 'order_dispatch_reminder_failed', { item_id: bad, error_class: 'TypeError' }]]);
    failing.mockRestore();
    await sweep();
    expect(await reminders(bad)).toBe(1);
  });

  it('a failing scheduled-order reminder step does not stop the dispatch reminder', async () => {
    const id = await confirmedOrder({ confirmedAgo: 20 });
    jest.spyOn(provider<OrderRepository>(OrderRepository), 'claimScheduleReminders').mockRejectedValueOnce(new TypeError('boom'));
    await expect(sweep()).rejects.toThrow('boom');
    expect(await reminders(id)).toBe(1);
  });

  it('the shop, and only the shop, receives one notification that asks to call a shipper', async () => {
    const id = await confirmedOrder({ confirmedAgo: 20 });
    await sweep();
    for (let pass = 0; pass < 200; pass += 1) {
      if ((await app.running.app.get(NotificationRuntime).dispatcher.dispatchOnce()).claimed === 0) break;
    }
    const code = String((await app.pool.query('SELECT COALESCE(app.shop_display_order(order_id), code) AS code FROM app.orders WHERE order_id = $1::uuid', [id])).rows[0].code);
    const inbox = await app.pool.query(`SELECT recipient_user_id::text AS recipient, app, category, title, body, target_type FROM app.notifications WHERE target_id = $1::uuid AND kind = 'ORDER_DISPATCH_REMINDER'`, [id]);
    expect(inbox.rows).toEqual([{ recipient: shop.userId, app: 'FOOD', category: 'REMINDERS', title: 'Chưa gọi shipper', body: `Đơn ${code} chưa được gọi shipper. Hãy bấm "Gọi shipper" cho đơn.`, target_type: 'ORDER' }]);
  });

  it('the queue follows the delivery view right and is FORBIDDEN, never empty, without it', async () => {
    const id = await confirmedOrder({ confirmedAgo: 40 });
    const seen = await queue(shopViewer.login);
    expect((seen.items as Json[]).map((item) => item.detail.order_id)).toContain(id);
    const denied = await queue(outsider.login);
    expect((denied.sources as Json[]).find((source) => source.kind === KIND)).toEqual({ kind: KIND, status: 'FORBIDDEN' });
    expect(denied.items).toEqual([]);
  });
});
