import { m14RouteAnswer } from './support/m14-fake-route';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { DeliveryCancel } from '../../apps/backend/src/orders-delivery/delivery/delivery-cancel';
import { DeliveryRecorder } from '../../apps/backend/src/orders-delivery/delivery/delivery-recorder';
import { DeliveryRepository } from '../../apps/backend/src/orders-delivery/delivery/delivery-repository';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { DriverRepository } from '../../apps/backend/src/orders-delivery/driver/driver-repository';
import { OrderTimeoutSweeper } from '../../apps/backend/src/orders-delivery/order-timeouts/order-timeout-sweeper';
import { OrderRecorder } from '../../apps/backend/src/orders-delivery/orders/order-recorder';
import { OrderRepository } from '../../apps/backend/src/orders-delivery/orders/order-repository';
import { OrderSweeper } from '../../apps/backend/src/orders-delivery/orders/order-sweeper';
import { APP_LOGGER } from '../../apps/backend/src/platform/logging/logging.module';
import { JsonLogger } from '../../apps/backend/src/platform/logging/json-logger';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { AuthApp, countRows, dataOf, startAuthApp } from './support/auth-fixtures';
import { cleanupOrders, codeOf, Customer, Dish, Json, newCustomer, newDish, newShipper, openAllWeek, PRIVACY, TERMS } from './support/m10-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';
import { liftOrderPlacementLimits } from './support/order-limits';

liftOrderPlacementLimits();

const BATCH = 50;
const LOG_INTERVAL_MS = 5 * 60_000;

interface Gate {
  readonly opened: Promise<void>;
  open(): void;
}

function gate(): Gate {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('order timeout sweeper — one failing item does not stop the others (#506 item 1)', () => {
  let app: AuthApp;
  let router: http.Server;
  let shop: ShopOwner;
  let customer: Customer;
  let dish: Dish;
  let policyVersion = 1;
  let addedPolicy = false;
  const drivers: string[] = [];
  const calls: string[] = [];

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
    await openAllWeek(app, shop.shopId);
    customer = await newCustomer(app, 'Khách quét hạn');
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

  afterEach(async () => {
    jest.restoreAllMocks();
    await timeouts().sweep();
  });

  afterAll(async () => {
    await removeCalls();
    await cleanupOrders(app, { shopIds: [shop.shopId], customerIds: [customer.userId], drivers, userIds: [customer.userId, shop.userId], policyAdded: addedPolicy });
    await app.close();
    await new Promise<void>((resolve) => router.close(() => resolve()));
  });

  const provider = <T>(token: unknown): T => app.running.app.get(token as never, { strict: false }) as T;
  const timeouts = (): OrderTimeoutSweeper => provider(OrderTimeoutSweeper);
  const logger = (): JsonLogger => provider(APP_LOGGER);

  async function removeCalls(): Promise<void> {
    const client = await app.pool.connect();
    const tables = ['wallet_ledger_entries', 'wallet_holds', 'delivery_events', 'delivery_assignments', 'deliveries', 'shipping_fee_agreement_events', 'shipping_fee_agreements', 'notification_reminders', 'notification_offer_rounds'];
    try {
      await client.query('BEGIN');
      for (const table of tables) await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      const assignments = 'SELECT assignment_id FROM app.delivery_assignments WHERE delivery_id = ANY($1::uuid[])';
      await client.query(`DELETE FROM app.wallet_ledger_entries WHERE commission_assignment_id IN (${assignments})`, [calls]);
      await client.query(`DELETE FROM app.wallet_holds WHERE commission_assignment_id IN (${assignments})`, [calls]);
      await client.query('DELETE FROM app.shipping_fee_agreement_events WHERE agreement_id IN (SELECT agreement_id FROM app.shipping_fee_agreements WHERE delivery_id = ANY($1::uuid[]))', [calls]);
      for (const table of ['shipping_fee_agreements', 'notification_reminders', 'notification_offer_rounds', 'delivery_events', 'delivery_assignments', 'deliveries']) {
        await client.query(`DELETE FROM app.${table} WHERE delivery_id = ANY($1::uuid[])`, [calls]);
      }
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      for (const table of tables) await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function post(path: string, body: unknown, expected: number): Promise<Json> {
    const response = await app.call('POST', path, { bearer: customer.token, headers: { 'idempotency-key': randomUUID() }, body });
    expect([response.status, response.text.slice(0, 300)]).toEqual([expected, response.text.slice(0, 300)]);
    return dataOf(response) as Json;
  }

  async function placeOrders(count: number, over: Json = {}): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const placed = await post(
        '/customers/me/orders',
        {
          client_ref: randomUUID(),
          shop_id: shop.shopId,
          lines: [{ item_id: dish.itemId, quantity: 1, unit_price_vnd: dish.price }],
          items_total_vnd: dish.price,
          recipient_name: 'Người nhận',
          recipient_phone: '0912345678',
          address: { address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội', lat: 21.0, lng: 105.82 },
          expected_quote: { status: 'PRICED', distance_m: 2500, fee_vnd: 10_000, reason: null, policy_version: policyVersion, snapshot: '21,105.8>21,105.82' },
          ...over,
        },
        201,
      );
      ids.push(String(placed.order_id));
    }
    return ids;
  }

  async function newCalls(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const created = await post(
        '/customers/me/deliveries',
        {
          recipient_name: 'Khách nhận',
          recipient_phone: '0912345678',
          pickup_address_text: '123 Đường Láng, Hà Nội',
          pickup_lat: 21.0005,
          pickup_lng: 105.8005,
          dropoff_address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
          dropoff_lat: 21.0,
          dropoff_lng: 105.82,
          goods_description: 'Hộp quà',
          fee_payer: 'SENDER',
        },
        201,
      );
      ids.push(String(created.delivery_id));
    }
    calls.push(...ids);
    return ids;
  }

  async function makeDue(table: 'orders' | 'deliveries' | 'delivery_assignments', ids: readonly string[]): Promise<void> {
    const key = table === 'orders' ? 'order_id' : 'delivery_id';
    const trigger = table === 'orders' ? 'timeout_snapshot_orders' : table === 'deliveries' ? 'timeout_snapshot_deliveries' : 'timeout_snapshot_assignments';
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER ${trigger}`);
      await client.query(
        `UPDATE app.${table} SET timeout_snapshot = timeout_snapshot || jsonb_build_object(
            'warning_at', to_char((clock_timestamp() - interval '2 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
            'cancel_at', to_char((clock_timestamp() - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
          ${table === 'orders' ? `timeout_next_reminder_at = clock_timestamp() - interval '1 hour' + make_interval(secs => array_position($1::uuid[], order_id)),` : ''}
          version = version + 1 WHERE ${key} = ANY($1::uuid[])`,
        [ids],
      );
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER ${trigger}`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  const pendingOrders = async (ids: readonly string[]): Promise<string[]> =>
    (await app.pool.query<{ order_id: string }>(`SELECT order_id FROM app.orders WHERE order_id = ANY($1::uuid[]) AND status = 'PENDING_CONFIRMATION'`, [ids])).rows.map((r) => r.order_id);
  const waitingCalls = async (ids: readonly string[]): Promise<string[]> =>
    (await app.pool.query<{ delivery_id: string }>(`SELECT delivery_id FROM app.deliveries WHERE delivery_id = ANY($1::uuid[]) AND state = 'waiting_driver'`, [ids])).rows.map((r) => r.delivery_id);

  function failOrders(ids: ReadonlySet<string>): void {
    const recorder = provider<OrderRecorder>(OrderRecorder);
    const record = recorder.record.bind(recorder);
    jest.spyOn(recorder, 'record').mockImplementation(async (context, input) => {
      if (ids.has(input.order.orderId)) throw new TypeError('secret 0912345678');
      return record(context, input);
    });
  }

  function failCalls(ids: ReadonlySet<string>): void {
    const record = DeliveryRecorder.prototype.record;
    jest.spyOn(DeliveryRecorder.prototype, 'record').mockImplementation(async function (this: DeliveryRecorder, context, input) {
      if (ids.has(input.delivery.deliveryId)) throw new TypeError('secret 0912345678');
      return record.call(this, context, input);
    });
  }

  async function isBlockingAnotherSession(pid: number): Promise<boolean> {
    const until = performance.now() + 10_000;
    while (performance.now() < until) {
      if ((await countRows(app.pool, 'SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [pid])) > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
  }

  const itemLogs = (spy: { mock: { calls: unknown[][] } }, event: string): unknown[][] => spy.mock.calls.filter((call) => call[1] === event);

  const KINDS = [
    { kind: 'order', event: 'order_timeout_order_failed', create: placeOrders, table: 'orders' as const, pending: pendingOrders, fail: failOrders },
    { kind: 'delivery', event: 'order_timeout_delivery_failed', create: newCalls, table: 'deliveries' as const, pending: waitingCalls, fail: failCalls },
  ];

  for (const { kind, event, create, table, pending, fail } of KINDS) {
    describe(`${kind} items`, () => {
      it('the first of a full batch fails: the other 49 are processed in the same pass and the log carries only the id and the error class', async () => {
        const ids = await create(BATCH);
        await makeDue(table, ids);
        fail(new Set([ids[0]!]));
        const log = jest.spyOn(logger(), 'log');

        await timeouts().sweep();

        expect(await pending(ids)).toEqual([ids[0]]);
        expect(itemLogs(log, event)).toEqual([['error', event, { item_id: ids[0], error_class: 'TypeError' }]]);
      });

      it('a full batch that keeps failing is logged once per interval and no longer takes the slots of the other items', async () => {
        const broken = await create(BATCH);
        const later = await create(1);
        await makeDue(table, [...broken, ...later]);
        fail(new Set(broken));
        const log = jest.spyOn(logger(), 'log');

        await timeouts().sweep();
        expect(await pending([...broken, ...later])).toHaveLength(BATCH + 1);
        await timeouts().sweep();

        expect(await pending(later)).toEqual([]);
        expect(await pending(broken)).toHaveLength(BATCH);
        expect(itemLogs(log, event)).toHaveLength(BATCH);

        jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LOG_INTERVAL_MS);
        await timeouts().sweep();
        expect(itemLogs(log, event)).toHaveLength(2 * BATCH);
      });

      it('more failing items than one batch are all retried in turn', async () => {
        const ids = await create(BATCH + 5);
        await makeDue(table, ids);
        fail(new Set(ids));
        const log = jest.spyOn(logger(), 'log');

        await timeouts().sweep();
        await timeouts().sweep();

        const logged = itemLogs(log, event).map((call) => (call[2] as { item_id: string }).item_id);
        expect([...logged].sort()).toEqual([...ids].sort());
      });
    });
  }

  it('a search_stopped call left under a cancelled order no longer takes a slot of the timeout batch', async () => {
    const [orderId] = await placeOrders(1);
    const asShop = async (path: string, body: unknown, expected: number): Promise<Json> => {
      const response = await app.call('POST', path, { bearer: shop.token, headers: { 'idempotency-key': randomUUID() }, body });
      expect([response.status, response.text.slice(0, 300)]).toEqual([expected, response.text.slice(0, 300)]);
      return dataOf(response) as Json;
    };
    const versionOf = async (): Promise<number> =>
      Number((await app.pool.query<{ version: number }>('SELECT version FROM app.orders WHERE order_id = $1::uuid', [orderId])).rows[0]!.version);
    await asShop(`/shop/me/orders/${orderId}/confirm`, { expected_version: 1 }, 200);
    await asShop(`/shop/me/orders/${orderId}/call-shipper`, { expected_version: await versionOf() }, 201);
    const deliveryId = (await app.pool.query<{ delivery_id: string }>('SELECT delivery_id FROM app.deliveries WHERE order_id = $1::uuid', [orderId])).rows[0]!.delivery_id;
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.deliveries DISABLE TRIGGER USER');
      await client.query(`UPDATE app.deliveries SET state = 'search_stopped', search_stopped_at = clock_timestamp(), ended_at = clock_timestamp(), version = version + 1 WHERE delivery_id = $1::uuid`, [deliveryId]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.deliveries ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    await asShop(`/shop/me/orders/${orderId}/cancel`, { expected_version: await versionOf(), reason: 'Hết món' }, 200);
    await makeDue('deliveries', [deliveryId]);
    const processed = jest.spyOn(timeouts(), 'delivery');

    await timeouts().sweep();

    expect(processed.mock.calls.map((call) => call[1])).not.toContain(deliveryId);
  });

  it('a failing timeout step does not stop the scheduled-order reminder', async () => {
    const [id] = await placeOrders(1, { scheduled_for: new Date(Date.now() + 90 * 60_000).toISOString() });
    const confirmed = await app.call('POST', `/shop/me/orders/${id}/confirm`, { bearer: shop.token, headers: { 'idempotency-key': randomUUID() }, body: { expected_version: 1 } });
    expect([confirmed.status, confirmed.text.slice(0, 300)]).toEqual([200, confirmed.text.slice(0, 300)]);
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER orders_guard');
      await client.query(`UPDATE app.orders SET scheduled_for = now() + interval '10 minutes' WHERE order_id = $1::uuid`, [id]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER orders_guard');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    jest.spyOn(timeouts(), 'sweep').mockRejectedValueOnce(new TypeError('secret 0912345678'));
    const log = jest.spyOn(logger(), 'log');

    const result = await provider<OrderSweeper>(OrderSweeper).sweep();

    expect(result).toEqual({ reminded: 1, skipped: 0 });
    expect(log.mock.calls).toContainEqual(['error', 'order_timeout_sweep_failed', { error_class: 'TypeError' }]);
  });

  it('two sweeper instances running together record each cancellation once', async () => {
    const orders = await placeOrders(BATCH);
    await makeDue('orders', orders);
    const deliveries = await newCalls(BATCH);
    await makeDue('deliveries', deliveries);
    const second = new OrderTimeoutSweeper(provider(TransactionManager), provider(OrderRepository), provider(DeliveryRepository), provider(DriverRepository), provider(OrderRecorder), provider(DeliveryRecorder), provider(DeliveryCancel), logger());

    await Promise.all([timeouts().sweep(), second.sweep()]);
    await timeouts().sweep();

    expect(await pendingOrders(orders)).toEqual([]);
    expect(await waitingCalls(deliveries)).toEqual([]);
    expect(await countRows(app.pool, `SELECT 1 FROM app.order_events WHERE order_id = ANY($1::uuid[]) AND type = 'order.confirmation_timeout'`, [orders])).toBe(BATCH);
    expect(await countRows(app.pool, `SELECT 1 FROM app.delivery_events WHERE delivery_id = ANY($1::uuid[]) AND event_type = 'delivery.cancelled_by_system'`, [deliveries])).toBe(BATCH);
  });

  it('a customer cancelling an accepted call while its pickup deadline is processed does not deadlock', async () => {
    const shipper = await newShipper(app, drivers);
    const [id] = await newCalls(1);
    const accepted = await app.call('POST', `/driver/deliveries/${id}/accept`, { bearer: shipper.token, headers: { 'idempotency-key': randomUUID() }, body: {} });
    expect(accepted.status).toBe(200);
    const version = Number((dataOf(accepted) as Json).version);
    await makeDue('delivery_assignments', [id!]);

    const repository = provider<DeliveryRepository>(DeliveryRepository);
    const lock = repository.lockActiveAssignment.bind(repository);
    const sweeperHoldsDelivery = gate();
    let sweeperPid: number | undefined;
    let customerWaitedOnSweeper = false;
    jest.spyOn(repository, 'lockActiveAssignment').mockImplementation(async (context, deliveryId) => {
      if (deliveryId === id && sweeperPid === undefined) {
        sweeperPid = (await context.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        sweeperHoldsDelivery.open();
        customerWaitedOnSweeper = await isBlockingAnotherSession(sweeperPid);
      }
      return lock(context, deliveryId);
    });

    const manager = provider<TransactionManager>(TransactionManager);
    const transact = manager.withTransaction.bind(manager);
    const deadlocks: unknown[] = [];
    jest.spyOn(manager, 'withTransaction').mockImplementation((work) =>
      transact(work).catch((error: unknown) => {
        if ((error as { reason?: string }).reason === 'DEADLOCK_DETECTED') deadlocks.push(error);
        throw error;
      }),
    );

    const sweeping = manager
      .withTransaction((context) => timeouts().delivery(context, id!))
      .then(
        () => 'ok',
        (error: unknown) => String((error as { reason?: string }).reason ?? error),
      );
    await sweeperHoldsDelivery.opened;
    const cancelling = app.call('POST', `/customers/me/deliveries/${id}/cancel`, { bearer: customer.token, headers: { 'idempotency-key': randomUUID() }, body: { reason: 'Không gửi nữa', expected_version: version } });
    const [swept, cancelled] = await Promise.all([sweeping, cancelling]);

    expect({ customerWaitedOnSweeper, swept, deadlocks, cancelled: [cancelled.status, codeOf(cancelled)] }).toEqual({
      customerWaitedOnSweeper: true,
      swept: 'ok',
      deadlocks: [],
      cancelled: [409, 'VERSION_CONFLICT'],
    });
    expect(await countRows(app.pool, `SELECT 1 FROM app.delivery_events WHERE delivery_id = $1::uuid AND event_type IN ('delivery.cancelled_by_system', 'delivery.cancelled_by_customer')`, [id])).toBe(1);
  });
});
