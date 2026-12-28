import { rolledBack } from './support/runtime-role';
import { marketStorageReady } from '../../apps/backend/src/platform/database/market-storage';
import { resolvePeriod, vietnamDay } from '../../apps/backend/src/admin/admin-m12/vietnam-time';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { DeliverySweeper } from '../../apps/backend/src/orders-delivery/delivery/delivery-sweeper';
import { DeliveryReportReader } from '../../apps/backend/src/orders-delivery/delivery/delivery-report-reader';
import { BusinessTradeReader } from '../../apps/backend/src/orders-delivery/orders/business-trade-reader';
import { marketCases, withMarketSwitch, withoutMarketLinks } from './support/market-isolation';
import { m14RouteAnswer } from './support/m14-fake-route';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { DeliveryRepository } from '../../apps/backend/src/orders-delivery/delivery/delivery-repository';
import { MarketFulfillment } from '../../apps/backend/src/orders-delivery/market/market-fulfillment';
import { AccountRecordReader } from '../../apps/backend/src/accounts/account-lifecycle/account-record-reader';
import { MarketAlerts } from '../../apps/backend/src/orders-delivery/market/market-alerts';
import { M14_ROUTING, M14RouteClient } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { ShipperLocationJanitor } from '../../apps/backend/src/orders-delivery/delivery/shipper-location-janitor';
import { PushDispatcher } from '../../apps/backend/src/notifications/push-dispatcher';
import { PUSH_PROVIDER, PushMessage } from '../../apps/backend/src/notifications/push-provider';
import { NotificationEventService } from '../../apps/backend/src/notifications/notification-event-service';
import { OutboxPublishEvent } from '../../apps/backend/src/platform/outbox/outbox-publisher';
import { eventually } from './support/async-helpers';
import { ApiResponse, AuthApp, createServiceArea, dataOf, errorCode, rowLockWaitersRunning, startAuthApp } from './support/auth-fixtures';
import { ageDelivery, Customer, Json, newCustomer, newShipper, PRIVACY, Shipper, TERMS, walletOf } from './support/m10-fixtures';
import { createShopOwner } from './support/shop-management-fixtures';

const tag = randomBytes(3).toString('hex').toUpperCase();

describe('F5 Integration: Customer Courier & COD Lifecycle (PostgreSQL 17)', () => {
  let app: AuthApp;
  let router: http.Server;
  let routeKm = 2.5;
  let alice: Customer;
  let bob: Customer;
  const drivers: string[] = [];
  const createdDeliveryIds: string[] = [];
  let addedPolicy = false;
  const sent: PushMessage[] = [];
  const pushProvider = {
    configured: true,
    async send(message: PushMessage) {
      sent.push(message);
      return { kind: 'SENT' };
    },
  };
  let pickupAreaName = '';

  beforeAll(async () => {
    router = http.createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(routeKm, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;

    app = await startAuthApp(
      {},
      {
        relaxTimeouts: true,
        configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } },
        overrides: [{ provide: PUSH_PROVIDER, useValue: pushProvider }, { provide: M14_ROUTING, useValue: { origin, timeoutMs: 3000 } }],
      },
    );

    pickupAreaName = `Khu vực lấy hàng công khai ${tag}`;
    const pickupAreaId = await createServiceArea(app.pool);
    await app.pool.query(
      `UPDATE app.service_areas
          SET name = $2, coverage_lat = 21.0, coverage_lng = 105.8, coverage_radius_m = 25
        WHERE service_area_id = $1::uuid`,
      [pickupAreaId, pickupAreaName],
    );

    alice = await newCustomer(app, `Khách Alice ${tag}`);
    bob = await newCustomer(app, `Khách Bob ${tag}`);

    const existing = await app.pool.query('SELECT 1 FROM app.shipping_fee_policy_versions LIMIT 1');
    if ((existing.rowCount ?? 0) === 0) {
      await app.pool.query(
        `INSERT INTO app.shipping_fee_policy_versions (version_id, version_no, schema_version, tiers, applied_by, applied_at) VALUES ($1::uuid, 1, 2, $2::jsonb, $3::uuid, now())`,
        [
          randomUUID(),
          JSON.stringify([
            { from_m: 0, to_m: 3000, fee_vnd: 10000 },
            { from_m: 3000, to_m: 6000, fee_vnd: 15000 },
            { from_m: 6000, to_m: 10000, fee_vnd: 20000 },
          ]),
          alice.userId,
        ],
      );
      addedPolicy = true;
    }
  });

  afterAll(async () => {
    try {
      await cleanup();
    } finally {
      await app.close();
      await new Promise<void>((resolve) => router.close(() => resolve()));
    }
  });

  async function cleanup(): Promise<void> {
    const client = await app.pool.connect();
    const tables = [
      'reviews',
      'complaint_messages',
      'complaint_attachments',
      'complaints',
      'delivery_tracking_links',
      'address_change_requests',
      'wallet_ledger_entries',
      'wallet_holds',
      'delivery_incidents',
      'delivery_events',
      'delivery_assignments',
      'deliveries',
      'driver_wallets',
      'shipping_fee_agreement_events',
      'shipping_fee_agreements',
      'shipping_fee_policy_versions',
    ];
    try {
      await client.query('BEGIN');
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      if (drivers.length > 0) {
        await client.query('DELETE FROM app.notification_pushes WHERE recipient_user_id IN (SELECT user_id FROM app.drivers WHERE driver_id = ANY($1::uuid[]))', [drivers]);
        const wallets = `SELECT wallet_id FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])`;
        await client.query(`DELETE FROM app.wallet_ledger_entries WHERE wallet_id IN (${wallets})`, [drivers]);
        await client.query(`DELETE FROM app.wallet_holds WHERE wallet_id IN (${wallets})`, [drivers]);
      }
      if (createdDeliveryIds.length > 0) {
        await client.query('DELETE FROM app.notification_offer_rounds WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.reviews WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.complaint_attachments WHERE complaint_id IN (SELECT complaint_id FROM app.complaints WHERE delivery_id = ANY($1::uuid[]))', [createdDeliveryIds]);
        await client.query('DELETE FROM app.complaint_messages WHERE complaint_id IN (SELECT complaint_id FROM app.complaints WHERE delivery_id = ANY($1::uuid[]))', [createdDeliveryIds]);
        await client.query('DELETE FROM app.complaints WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.address_change_requests WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.delivery_tracking_links WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.delivery_incidents WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.order_chat_messages WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.delivery_events WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.delivery_assignments WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query(
          'DELETE FROM app.shipping_fee_agreement_events WHERE agreement_id IN (SELECT agreement_id FROM app.shipping_fee_agreements WHERE delivery_id = ANY($1::uuid[]))',
          [createdDeliveryIds],
        );
        await client.query('DELETE FROM app.shipping_fee_agreements WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
        await client.query('DELETE FROM app.deliveries WHERE delivery_id = ANY($1::uuid[])', [createdDeliveryIds]);
      }
      if (drivers.length > 0) {
        await client.query('DELETE FROM app.shipper_latest_locations WHERE driver_id = ANY($1::uuid[])', [drivers]);
        await client.query('DELETE FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])', [drivers]);
      }
      if (addedPolicy) {
        await client.query('DELETE FROM app.shipping_fee_policy_versions');
      }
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

  const asCustomer = (c: Customer, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key = randomUUID()): Promise<ApiResponse> =>
    app.call(method, path, { bearer: c.token, ...(method !== 'GET' ? { headers: { 'idempotency-key': key } } : {}), ...(body === undefined ? {} : { body }) });

  const asShipper = (s: Shipper, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key = randomUUID()): Promise<ApiResponse> =>
    app.call(method, path, { bearer: s.token, ...(method !== 'GET' ? { headers: { 'idempotency-key': key } } : {}), ...(body === undefined ? {} : { body }) });

  async function authorizationDelivery(agreed = false): Promise<Json> {
    const response = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Initial recipient',
      recipient_phone: '0912345678',
      pickup_address_text: 'Nhà riêng số 12, gọi cửa sau (ghi chú lấy hàng riêng)',
      pickup_lat: 21.0,
      pickup_lng: 105.8,
      dropoff_address_text: 'Test dropoff, Phường Giao Cũ',
      dropoff_lat: 21.01,
      dropoff_lng: 105.82,
      goods_description: 'Test goods',
      fee_payer: 'SENDER',
      ...(agreed ? { agreed_fee: { amount_vnd: 20000 } } : {}),
    });
    expect(response.status).toBe(201);
    const delivery = dataOf(response) as Json;
    createdDeliveryIds.push(String(delivery.delivery_id));
    return delivery;
  }

  it('delivery readers still work for a runtime role without any market privileges', async () => {
    const repo = app.running.app.get(DeliveryRepository);
    const customer = await newCustomer(app, 'Khách gửi hàng');
    const response = await asCustomer(customer, 'POST', '/customers/me/deliveries', {
      recipient_name: 'An', recipient_phone: '0912345678', pickup_address_text: 'A', pickup_lat: 21, pickup_lng: 105.8,
      dropoff_address_text: 'B', dropoff_lat: 21.01, dropoff_lng: 105.82, goods_description: 'Quà', fee_payer: 'SENDER',
    });
    expect(response.status).toBe(201);
    const deliveryId = String(dataOf(response).delivery_id);
    createdDeliveryIds.push(deliveryId);
    await rolledBack(app, async (tx) => {
      await tx.query('GRANT USAGE ON SCHEMA app TO ship11_runtime_probe');
      await tx.query('GRANT SELECT ON app.deliveries, app.orders TO ship11_runtime_probe');
      await tx.query('GRANT EXECUTE ON FUNCTION app.shop_display_delivery(uuid) TO ship11_runtime_probe');
      await tx.query('SET LOCAL ROLE ship11_runtime_probe');
      expect(await marketStorageReady(tx)).toBe(false);
      expect(await repo.listByOrder(tx, randomUUID())).toEqual([]);
      expect(await repo.listActiveOfCustomer(tx, customer.userId)).toMatchObject([{ deliveryId }]);
      expect(await repo.listEndedOfCustomer(tx, customer.userId, 10)).toEqual([]);
      expect(await repo.findOfCustomer(tx, deliveryId, customer.userId)).toMatchObject({ deliveryId, source: 'CUSTOMER' });
    });
  });

  it.each(marketCases)('personal courier through history with market initial=$initial missingLink=$missingLink', async ({ initial, missingLink }) => {
    const read = (response: ApiResponse): Json => {
      expect([response.status, response.status === 200 ? '' : response.text]).toEqual([200, '']);
      return dataOf(response);
    };
    await withMarketSwitch(app, alice.userId, missingLink, async (toggle) => {
      await toggle(initial);
      const d = await authorizationDelivery();
      const path = '/customers/me/deliveries/' + d.delivery_id;
      const driverPath = '/driver/deliveries/' + d.delivery_id;
      await toggle(!initial);
      const active = read(await asCustomer(alice, 'GET', '/customers/me/deliveries?scope=active'));
      expect(active.deliveries).toContainEqual(expect.objectContaining({ delivery_id: d.delivery_id }));
      expect(read(await asCustomer(alice, 'GET', path))).toMatchObject({ can: { request_address_change: true }, pickup: { lat: 21 } });
      read(await asCustomer(alice, 'POST', path + '/address-change-request', {
        expected_version: d.version, recipient_name: 'Nguyen A', recipient_phone: '0991234567',
        address_text: 'Updated dropoff', lat: 21.0143, lng: 105.8124,
      }));
      await toggle(initial);
      const driver = await newShipper(app, drivers, 100_000);
      const accepted = read(await asShipper(driver, 'POST', driverPath + '/accept', {}));
      await toggle(!initial);
      const picked = read(await asShipper(driver, 'POST', driverPath + '/pickup', { expected_version: accepted.version }));
      await toggle(initial);
      read(await asShipper(driver, 'POST', driverPath + '/complete', { expected_version: picked.version }));
      await toggle(!initial);
      const ended = read(await asCustomer(alice, 'GET', '/customers/me/deliveries?scope=history'));
      expect(ended.deliveries.find((x: Json) => x.delivery_id === d.delivery_id)).toMatchObject({
        state: 'completed', fee: { amount_vnd: 10_000 }, recipient: { address_text: 'Updated dropoff' },
      });
    });
  });

  it('market: off by default, no inventory, limits, atomic cancellation, buyer-authorized dispatch even after switch-off', async () => {
    const seller = await newCustomer(app, 'Nguyễn Mai');
    const buyer = await newCustomer(app, 'Trần Anh');
    const address = async (who: Customer, latitude: number) => {
      const response = await asCustomer(who, 'POST', '/customers/me/addresses', {
        label: 'HOME',
        recipient_name: who === seller ? 'Tên riêng điểm lấy' : 'Nguyễn An',
        contact_phone: who.phone.local,
        address_description: '12 Đường Riêng',
        latitude,
        longitude: 105.8,
      });
      expect(response.status).toBe(201);
      return dataOf(response).id;
    };
    const pickup = await address(seller, 21);
    const destination = await address(buyer, 21.01);
    const post = (who: Customer, path: string, body: unknown, key = randomUUID()) => asCustomer(who, 'POST', '/market/' + path, body, key);
    const payload = {
      address_id: pickup,
      title: 'Dâu tây vườn',
      price: 45000,
      unit: 'hộp',
      description: '500 g mỗi hộp',
      category: 'produce',
      hours: 6,
      image: {
        content_type: 'image/png',
        data_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO++o5cAAAAASUVORK5CYII=',
      },
    };
    const ok = (response: ApiResponse): Json => {
      expect([response.status, response.status === 200 ? '' : response.text]).toEqual([200, '']);
      return dataOf(response);
    };
    const toggle = async (enabled: boolean) =>
      app.pool.query(
        `INSERT INTO app.system_settings(setting_key,bool_value,version,updated_by,updated_at)
          VALUES ('market_enabled',$1,1,$2,now()) ON CONFLICT (setting_key) DO UPDATE SET bool_value=$1,version=app.system_settings.version+1`,
        [enabled, seller.userId],
      );
    const uid = seller.userId;
    try {
      expect(ok(await app.call('GET', '/market/config')).enabled).toBe(false);
      expect(errorCode(await post(seller, 'listings', payload))).toBe('MARKET_CLOSED');
      await toggle(true);
      expect(errorCode(await post(seller, 'listings', { ...payload, use_by: new Date(Date.now() + 3600000).toISOString() }))).toBe(
        'MARKET_USE_BY',
      );
      for (const invalid of [{ title: '' }, { price: 10000001 }, { quantity: 1 }, { description: 'x'.repeat(401) }]) {
        expect((await post(seller, 'listings', { ...payload, ...invalid })).status).toBe(400);
      }
      for (const offset of [16, 20]) {
        const bad = Buffer.from(payload.image.data_base64, 'base64');
        bad.writeUInt32BE(0, offset);
        expect(
          (await post(seller, 'listings', { ...payload, image: { ...payload.image, data_base64: bad.toString('base64') } })).status,
        ).toBe(400);
      }
      await app.pool.query(
        `INSERT INTO app.menu_moderation_terms(term_id,kind,term,folded_term,created_by,created_at)
          VALUES ($1,'BANNED','cam754','cam754',$2,now())`,
        [randomUUID(), uid],
      );
      expect(errorCode(await post(seller, 'listings', { ...payload, description: 'Cấm754' }))).toBe('MARKET_BANNED_TERM');
      await app.pool.query(
        `INSERT INTO app.system_settings(setting_key,bool_value,version,updated_by,updated_at)
          VALUES ('market_moderation_enabled',true,1,$1,now()) ON CONFLICT (setting_key) DO UPDATE SET bool_value=true`,
        [uid],
      );
      const pending = ok(await post(seller, 'listings', payload));
      expect(pending.state).toBe('pending');
      expect((await app.call('GET', '/market/images/' + pending.id)).status).toBe(409);
      expect(errorCode(await post(seller, 'listings/' + pending.id, { action: 'show', version: 1 }))).toBe('MARKET_UNAVAILABLE');
      await app.pool.query("UPDATE app.system_settings SET bool_value=false WHERE setting_key='market_moderation_enabled'");
      const expired = ok(await post(seller, 'listings', payload)).id;
      expect(errorCode(await post(buyer, 'listings/' + expired, { action: 'hide', version: 1 }))).toBe('MARKET_UNAVAILABLE');
      ok(await post(seller, 'listings/' + expired, { action: 'hide', version: 1 }));
      expect(ok(await app.call('GET', '/market/listings')).items).toEqual([]);
      ok(await post(seller, 'listings/' + expired, { action: 'show', version: 2 }));
      await app.pool.query(
        "UPDATE app.market_listings SET created_at=now()-interval '7 hours',expires_at=now()-interval '1 minute' WHERE id=$1",
        [expired],
      );
      expect(errorCode(await post(buyer, 'quotes', { listing_id: expired, address_id: destination, quantity: 1 }))).toBe(
        'MARKET_UNAVAILABLE',
      );
      const { image, ...repost } = payload;
      const id = ok(await post(seller, 'listings', { ...repost, copy_id: expired })).id;
      expect(image.content_type).toBe('image/png');
      const routeClient = app.running.app.get(M14RouteClient);
      const originalRoute = routeClient.route.bind(routeClient);
      const changed = jest.spyOn(M14RouteClient.prototype, 'route').mockImplementationOnce(async (from, to) => {
        await app.running.app.get(TransactionManager).withTransaction(async (tx) => {
          await tx.query('SELECT id FROM app.market_listings WHERE id=$1 FOR UPDATE NOWAIT', [id]);
          await tx.query('UPDATE app.market_listings SET version=version+1 WHERE id=$1', [id]);
        });
        return originalRoute(from, to);
      });
      try {
        expect(errorCode(await post(buyer, 'quotes', { listing_id: id, address_id: destination, quantity: 1 }))).toBe('VERSION_CONFLICT');
        expect(changed).toHaveBeenCalledTimes(1);
      } finally {
        changed.mockRestore();
      }
      const feed = ok(await app.call('GET', '/market/listings?q=dau'));
      expect(feed.items).toEqual([expect.objectContaining({ id, state: 'active' })]);
      expect(JSON.stringify(feed)).not.toContain('Đường Riêng');
      ok(await post(buyer, 'listings/' + id, { action: 'save', version: feed.items[0].version }));
      expect(ok(await asCustomer(buyer, 'GET', '/market/browse?saved=1&address_id=' + destination)).items).toHaveLength(1);
      const cart = { listing_id: id, address_id: destination, quantity: 2 };
      expect(errorCode(await post(seller, 'quotes', { ...cart, address_id: pickup }))).toBe('MARKET_UNAVAILABLE');
      const q = ok(await post(buyer, 'quotes', cart));
      expect(q).not.toHaveProperty('distance');
      for (const quantity of [0, 1000, 999]) expect((await post(buyer, 'quotes', { ...cart, quantity })).status).toBe(400);
      const imageResponse = await fetch(app.running.baseUrl + '/v1/market/images/' + id);
      expect(imageResponse.headers.get('cache-control')).toContain('max-age=60');
      await imageResponse.arrayBuffer();
      const report = () => post(buyer, 'listings/' + id, { action: 'report', version: q.version });
      ok(await report());
      await app.pool.query("UPDATE app.market_marks SET report='reviewed' WHERE listing_id=$1", [id]);
      ok(await report());
      expect((await app.pool.query('SELECT report FROM app.market_marks WHERE listing_id=$1', [id])).rows[0].report).toBe('reviewed');
      const buy = { ...cart, version: q.version, address_version: q.address_version, fee: q.fee, authorize_shipping: true };
      expect(errorCode(await post(buyer, 'orders', { ...buy, fee: 1 }))).toBe('VERSION_CONFLICT');
      const stale = ok(await post(buyer, 'orders', buy));
      await app.pool.query("UPDATE app.market_orders SET deadline=now()-interval '1 minute' WHERE id=$1", [stale.id]);
      const alerts = app.running.app.get(MarketAlerts);
      await alerts.sweep();
      await alerts.sweep();
      const notices = await app.pool.query('SELECT notification_id FROM app.notifications WHERE dedupe_key LIKE $1', [
        'market:%:' + stale.id + ':1:expired',
      ]);
      expect(notices.rows).toHaveLength(2);
      expect(errorCode(await post(seller, 'orders/' + stale.id, { action: 'accept', version: 1 }))).toBe('DELIVERY_STATE_CONFLICT');
      expect(ok(await app.call('GET', '/market/listings')).items[0]).not.toHaveProperty('available');
      const key = randomUUID();
      const broken = jest.spyOn(alerts, 'notify').mockRejectedValueOnce(new Error('rollback market order'));
      try {
        expect((await post(buyer, 'orders', buy, key)).status).toBe(500);
        expect((await app.pool.query('SELECT id FROM app.market_orders WHERE buyer=$1 AND id<>$2', [buyer.userId, stale.id])).rowCount).toBe(
          0,
        );
        expect(
          (await app.pool.query('SELECT order_id FROM app.market_events WHERE actor=$1 AND order_id<>$2', [buyer.userId, stale.id])).rowCount,
        ).toBe(0);
      } finally {
        broken.mockRestore();
      }
      const first = ok(await post(buyer, 'orders', buy, key));
      expect(ok(await post(buyer, 'orders', buy, key))).toEqual(first);
      const second = ok(await post(buyer, 'orders', buy));
      const race = await Promise.all([post(buyer, 'orders', buy), post(buyer, 'orders', buy)]);
      expect(race.filter((r) => r.status === 200)).toHaveLength(1);
      expect(errorCode(race.find((r) => r.status !== 200)!)).toBe('ORDER_OPEN_LIMIT_REACHED');
      for (const row of [second, ok(race.find((r) => r.status === 200)!)])
        ok(await post(buyer, 'orders/' + row.id, { action: 'cancel', version: 1 }));
      ok(await post(buyer, 'orders/' + first.id, { action: 'cancel', version: 1 }));
      const secondAddress = await address(bob, 21.02);
      const held = await Promise.all([post(buyer, 'orders', buy), post(bob, 'orders', { ...buy, address_id: secondAddress })]);
      expect(held.map((r) => r.status)).toEqual([200, 200]);
      const order = ok(held[0]!);
      const owner = buyer;
      ok(await post(bob, 'orders/' + ok(held[1]!).id, { action: 'cancel', version: 1 }));
      expect(ok(await asCustomer(owner, 'GET', '/market/history'))).toEqual({ exists: true });
      const notice = await app.pool.query('SELECT notification_id FROM app.notifications WHERE dedupe_key=$1', [
        'market:sell:' + order.id + ':1',
      ]);
      const open = await asCustomer(seller, 'POST', '/notifications/' + notice.rows[0].notification_id + '/open', {});
      expect(dataOf(open).target).toMatchObject({ market_order_id: order.id, market_side: 'sell' });
      await app.pool.query(
        "UPDATE app.market_listings SET created_at=now()-interval '7 hours',expires_at=now()-interval '1 minute' WHERE id=$1",
        [id],
      );
      await toggle(false);
      expect(errorCode(await post(buyer, 'orders', buy))).toBe('MARKET_CLOSED');
      const path = 'orders/' + order.id;
      expect(errorCode(await post(buyer, path, { action: 'accept', version: 1 }))).toBe('MARKET_UNAVAILABLE');
      ok(await post(seller, path, { action: 'accept', version: 1 }));
      routeKm = 4.5;
      const routeAfterCacheExpiry = await app.running.app
        .get(M14RouteClient)
        .route({ lat: 21, lng: 105.8 }, { lat: owner === buyer ? 21.01 : 21.02, lng: 105.8 }, Date.now() + 6 * 60_000);
      expect(routeAfterCacheExpiry?.distanceM).toBe(4500);
      expect(ok(await post(seller, path, { action: 'dispatch', version: 2 })).state).toBe('reprice');
      expect(errorCode(await post(seller, path, { action: 'approve', version: 3 }))).toBe('MARKET_UNAVAILABLE');
      expect(ok(await asCustomer(owner, 'GET', '/market/orders?side=buy&id=' + order.id)).items).toEqual([
        expect.objectContaining({ fee: 15000, delivery_id: null }),
      ]);
      ok(await post(owner, path, { action: 'approve', version: 3 }));
      const period = resolvePeriod('7d', Date.now());
      const reports = (range = period) =>
        app.running.app.get(TransactionManager).withTransaction(async (tx) => {
          const reader = new BusinessTradeReader();
          const trade = await reader.summary(tx, range, false, { shop: false, driver: false });
          const deliveries = await new DeliveryReportReader().summary(tx, 'created', range.fromMs, range.toMs);
          return {
            transactions: Number(trade.transactions),
            goods: Number(trade.goods_vnd),
            deliveryGoods: deliveries.goodsValueVnd,
            days: await reader.timeline(tx, range),
          };
        });
      const baseline = await reports();
      const dispatch = { action: 'dispatch', version: 4 };
      const k = randomUUID();
      const created = ok(await post(seller, path, dispatch, k));
      expect(ok(await post(seller, path, dispatch, k))).toEqual(created);
      expect(errorCode(await post(seller, path, dispatch))).toBe('VERSION_CONFLICT');
      const orders = ok(await asCustomer(owner, 'GET', '/market/orders?side=buy'));
      const firstId = orders.items[0].delivery_id;
      expect(firstId).toBeTruthy();
      const expected = {
        transactions: baseline.transactions + 1,
        goods: baseline.goods + 90_000,
        deliveryGoods: baseline.deliveryGoods + 90_000,
      };
      expect(await reports()).toMatchObject(expected);
      await ageDelivery(app, firstId, 1440);
      await app.running.app.get(DeliverySweeper).sweep();
      const stopped = ok(await asCustomer(seller, 'GET', '/market/orders?side=sell&id=' + order.id)).items[0];
      expect(stopped.stage).toBe('retry');
      const today = resolvePeriod('today', Date.now());
      const beforeRetry = await reports(today);
      ok(await post(seller, path, { action: 'dispatch', version: stopped.version }));
      const deliveryId = ok(await asCustomer(owner, 'GET', '/market/orders?side=buy&id=' + order.id)).items[0].delivery_id;
      expect(deliveryId).toBeTruthy();
      expect(deliveryId).not.toBe(firstId);
      expect(await reports(today)).toMatchObject({ goods: beforeRetry.goods + 90000, deliveryGoods: beforeRetry.deliveryGoods + 90000 });
      const attempts = await app.pool.query(
        `SELECT d.delivery_id,d.source,d.previous_delivery_id,d.created_at FROM app.deliveries d
           JOIN app.market_delivery_links m USING (delivery_id) WHERE m.order_id=$1 ORDER BY m.attempt`,
        [order.id],
      );
      expect(attempts.rows).toMatchObject([
        { delivery_id: firstId, source: 'MARKET', previous_delivery_id: null },
        { delivery_id: deliveryId, source: 'MARKET', previous_delivery_id: firstId },
      ]);
      const day = vietnamDay(attempts.rows[0].created_at.getTime());
      expect(day).not.toBe(vietnamDay(attempts.rows[1].created_at.getTime()));
      expect(await reports()).toMatchObject(expected);
      expect(ok(await asCustomer(owner, 'GET', '/customers/me/deliveries')).deliveries).toHaveLength(0);
      const delivery = ok(await asCustomer(owner, 'GET', '/customers/me/deliveries/' + deliveryId));
      expect(delivery).toMatchObject({
        source: 'CUSTOMER',
        cod_vnd: 90000,
        recipient_pays_vnd: 105000,
        can: { request_address_change: false },
        pickup: { lat: null, phone: '' },
      });
      expect(errorCode(await asCustomer(seller, 'GET', '/customers/me/deliveries/' + deliveryId))).toBe('DELIVERY_NOT_FOUND');
      const driver = await newShipper(app, drivers);
      const route = '/driver/deliveries/' + deliveryId;
      const offers = ok(await asShipper(driver, 'GET', '/driver/deliveries/offers')).offers as Json[];
      const offer = offers.find((entry) => entry.delivery_id === deliveryId);
      expect(offer).toMatchObject({ advance_vnd: 90000, shop: { name: 'Người bán trên Chợ' } });
      expect(JSON.stringify(offer)).not.toContain('Tên riêng điểm lấy');
      const accepted = ok(await asShipper(driver, 'POST', route + '/accept', {}));
      expect(accepted.goods.advance_vnd).toBe(90000);
      const tracking = '/customers/me/deliveries/' + deliveryId;
      const link = dataOf(await asCustomer(owner, 'POST', tracking + '/tracking-link'));
      ok(await asCustomer(owner, 'POST', tracking + '/tracking-link/toggle-location', { share_location: true }));
      const locations = async () => [
        ok(await asCustomer(owner, 'GET', tracking)).location,
        ok(await app.call('GET', '/public/tracking/' + link.token)).location,
      ];
      expect(await locations()).toEqual([null, null]);
      const chat = await asCustomer(owner, 'POST', '/customers/me/deliveries/' + deliveryId + '/chat', { body: 'Chào tài xế' });
      expect(chat.status).toBe(201);
      expect((dataOf(chat) as Json).message.sender).toEqual({ role: 'CUSTOMER', name: 'Người mua', mine: true });
      await withoutMarketLinks(app, async () => {
        await alerts.sweep();
        expect(ok(await asCustomer(owner, 'GET', '/market/history'))).toEqual({ exists: true });
        expect(ok(await asCustomer(owner, 'GET', '/customers/me/deliveries/' + deliveryId)).pickup).toEqual(delivery.pickup);
        expect(errorCode(await asShipper(driver, 'POST', route + '/pickup', { expected_version: accepted.version }))).toBe(
          'MARKET_STORAGE_UNAVAILABLE',
        );
      });
      const picked = ok(await asShipper(driver, 'POST', route + '/pickup', { expected_version: accepted.version }));
      expect(await locations()).toEqual([
        expect.objectContaining({ lat: expect.any(Number) }),
        expect.objectContaining({ lat: expect.any(Number) }),
      ]);
      ok(await asShipper(driver, 'POST', route + '/complete', { expected_version: picked.version }));
      expect(ok(await asCustomer(seller, 'GET', '/market/orders?side=sell&id=' + order.id)).items[0].stage).toBe('completed');
      const final = await reports();
      expect(final).toMatchObject(expected);
      const initialDay = baseline.days.find((entry) => entry.day === day)!;
      expect(final.days.find((entry) => entry.day === day)).toEqual({ ...initialDay, completed: Number(initialDay.completed) + 1 });
      expect(ok(await asCustomer(owner, 'GET', '/customers/me/deliveries?scope=history')).deliveries).toHaveLength(0);
      const legacyCustomerRows = await app.pool.query(
        "SELECT delivery_id FROM app.deliveries WHERE requested_by=$1 AND source='CUSTOMER' AND delivery_id=ANY($2::uuid[])",
        [owner.userId, [firstId, deliveryId]],
      );
      expect(legacyCustomerRows.rows).toEqual([]);
      expect(
        (await app.pool.query('SELECT action FROM app.market_events WHERE order_id=$1 ORDER BY version', [order.id])).rows.map(
          (e) => e.action,
        ),
      ).toEqual(['authorize_shipping', 'accept', 'reprice', 'approve', 'dispatch', 'dispatch']);
      await toggle(true);
      const listing = ok(await post(seller, 'listings', payload)).id;
      const currentCart = { ...cart, listing_id: listing };
      const currentQuote = ok(await post(buyer, 'quotes', currentCart));
      const next = { ...buy, listing_id: listing, version: currentQuote.version, fee: currentQuote.fee };
      const read = async (id: string, sell = true) =>
        ok(await asCustomer(sell ? seller : buyer, 'GET', '/market/orders?side=' + (sell ? 'sell' : 'buy') + '&id=' + id)).items[0];
      const send = async () => {
        const { id } = ok(await post(buyer, 'orders', next));
        const path = 'orders/' + id;
        ok(await post(seller, path, { action: 'accept', version: 1 }));
        ok(await post(seller, path, { action: 'dispatch', version: 2, fee_payer: 'SHOP' }));
        const details = await read(id, false);
        expect(details).toMatchObject({ fee_payer: 'SHOP', buyer_total_vnd: 90000, stage: 'waiting_driver' });
        const tripId = details.delivery_id;
        const customerPath = '/customers/me/deliveries/' + tripId;
        const shipment = ok(await asCustomer(buyer, 'GET', customerPath));
        expect(shipment).toMatchObject({ recipient_pays_vnd: 90000, fee: { payer: 'SENDER' } });
        return { id, path, tripId, customerPath, shipment, shipPath: '/driver/deliveries/' + tripId };
      };
      const retry = await send();
      await ageDelivery(app, retry.tripId, 1440);
      await app.running.app.get(DeliverySweeper).sweep();
      expect((await read(retry.id)).stage).toBe('retry');
      const [recalled, cancelled] = await Promise.all([
        post(seller, retry.path, { action: 'dispatch', version: 3, fee_payer: 'SHOP' }),
        post(buyer, retry.path, { action: 'cancel', version: 3 }),
      ]);
      ok(cancelled);
      expect([200, 409]).toContain(recalled.status);
      expect((await read(retry.id)).stage).toBe('cancelled');
      expect(
        (
          await app.pool.query(
            `SELECT 1 FROM app.market_delivery_links x JOIN app.deliveries d USING(delivery_id)
          WHERE x.order_id=$1 AND d.ended_at IS NULL`,
            [retry.id],
          )
        ).rowCount,
      ).toBe(0);
      const direct = await send();
      await ageDelivery(app, direct.tripId, 1440);
      await app.running.app.get(DeliverySweeper).sweep();
      const prior = ok(await asCustomer(buyer, 'GET', direct.customerPath));
      ok(await post(seller, direct.path, { action: 'dispatch', version: 3, fee_payer: 'SHOP' }));
      const newId = (await read(direct.id)).delivery_id;
      expect(newId).not.toBe(direct.tripId);
      ok(await asCustomer(buyer, 'POST', direct.customerPath + '/cancel', { expected_version: prior.version, reason: 'Người mua đổi ý' }));
      expect((await app.pool.query('SELECT state FROM app.deliveries WHERE delivery_id=$1', [newId])).rows).toEqual([
        { state: 'cancelled_by_merchant' },
      ]);
      expect((await read(direct.id)).stage).toBe('cancelled');
      expect(
        (await app.pool.query('SELECT action,fee_payer FROM app.market_events WHERE order_id=$1 AND version=5', [direct.id])).rows,
      ).toEqual([{ action: 'cancel', fee_payer: 'SHOP' }]);
      const back = await send();
      const returning = await newShipper(app, drivers, 100000);
      const acceptedBack = ok(await asShipper(returning, 'POST', back.shipPath + '/accept', {}));
      expect(acceptedBack.goods.advance_vnd).toBe(90000);
      ok(await asShipper(returning, 'POST', back.shipPath + '/fee/counter', { amount_vnd: 28000 }));
      const offerBack = (await read(back.id)).trip;
      expect(offerBack.fee_decision.offered_vnd).toBe(28000);
      const decision = { expected_version: offerBack.version, expected_fee_vnd: 28000 };
      expect(errorCode(await asCustomer(buyer, 'POST', back.customerPath + '/fee/counter-accept', decision))).toBe('DELIVERY_NOT_FOUND');
      expect(ok(await asCustomer(seller, 'POST', back.customerPath + '/fee/counter-accept', decision))).toEqual({ delivery_id: back.tripId });
      const pickupBack = ok(await asShipper(returning, 'GET', back.shipPath));
      const pickedBack = ok(await asShipper(returning, 'POST', back.shipPath + '/pickup', { expected_version: pickupBack.version }));
      ok(
        await asCustomer(buyer, 'POST', back.customerPath + '/cancel-after-pickup', {
          expected_version: pickedBack.version,
          reason: 'Không thể nhận hàng',
        }),
      );
      const incident = await read(back.id);
      expect(incident).toMatchObject({ stage: 'incident', custody: 'SHIPPER', fee: 28000, trip: { phone: expect.any(String) } });
      expect(incident.trip).not.toHaveProperty('driver_id');
      expect((await read(back.id, false)).trip).toBeNull();
      const active = (userId: string) =>
        app.running.app.get(TransactionManager).withTransaction((tx) => app.running.app.get(AccountRecordReader).ordersActive(tx, userId));
      expect(await active(uid)).toBe(1);
      expect(await active(buyer.userId)).toBe(1);
      const returnKey = randomUUID();
      const receive = () => post(seller, back.path, { action: 'returned', version: incident.version }, returnKey);
      expect(ok(await receive())).toEqual(ok(await receive()));
      expect(await active(uid)).toBe(0);
      expect(await read(back.id)).toMatchObject({ stage: 'cancelled', custody: 'SHOP', fee: 28000, trip: null });
      const blocked = await send();
      ok(await asShipper(returning, 'POST', blocked.shipPath + '/accept', {}));
      const pendingBlock = ok(await post(buyer, 'orders', next));
      expect(errorCode(await post(buyer, 'orders', next))).toBe('ORDER_RATE_LIMITED');
      await app.running.app.get(TransactionManager).withTransaction(async (tx) => {
        await tx.query("UPDATE app.market_listings SET state='blocked',version=version+1 WHERE id=$1", [listing]);
        await app.running.app.get(MarketFulfillment).block(tx, listing, randomUUID());
      });
      expect((await read(blocked.id)).stage).toBe('cancelled');
      expect((await read(pendingBlock.id)).stage).toBe('cancelled');
      expect((await walletOf(app, returning)).held).toBe(0);
      expect(errorCode(await post(buyer, 'quotes', currentCart))).toBe('MARKET_BLOCKED');
      expect(errorCode(await post(seller, blocked.path, { action: 'dispatch', version: 3 }))).toBe('MARKET_BLOCKED');
      const lastListing = ok(await post(seller, 'listings', payload));
      ok(await post(seller, 'listings/' + lastListing.id, { action: 'sold', version: 1 }));
      expect(errorCode(await post(buyer, 'quotes', { ...cart, listing_id: lastListing.id }))).toBe('MARKET_UNAVAILABLE');
    } finally {
      routeKm = 2.5;
      const links = await app.pool.query(
        'DELETE FROM app.market_delivery_links WHERE order_id IN (SELECT id FROM app.market_orders WHERE seller=$1) RETURNING delivery_id',
        [uid],
      );
      for (const row of links.rows) createdDeliveryIds.push(row.delivery_id);
      await app.pool.query('DELETE FROM app.market_marks WHERE user_id=$1', [buyer.userId]);
      await app.pool.query('DELETE FROM app.market_events WHERE order_id IN (SELECT id FROM app.market_orders WHERE seller=$1)', [uid]);
      await app.pool.query('DELETE FROM app.market_orders WHERE seller=$1', [uid]);
      await app.pool.query('DELETE FROM app.market_listings WHERE seller=$1', [uid]);
      await app.pool.query("DELETE FROM app.menu_moderation_terms WHERE created_by=$1 AND folded_term='cam754'", [uid]);
      await app.pool.query(
        "DELETE FROM app.system_settings WHERE setting_key IN ('market_enabled','market_moderation_enabled') AND updated_by=$1",
        [uid],
      );
    }
  });

  it('a STANDARD fee repriced before acceptance stays at the new band for both readers', async () => {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const customerPath = `/customers/me/deliveries/${delivery.delivery_id}`;
    expect(delivery.fee.amount_vnd).toBe(10000);
    routeKm = 4.5;
    try {
      const changed = await asCustomer(alice, 'POST', `${customerPath}/address-change-request`, {
        expected_version: delivery.version, recipient_name: 'Updated recipient', recipient_phone: '0991234567',
        address_text: 'Updated dropoff', lat: 21.025, lng: 105.85,
      });
      expect(changed.status).toBe(200);
      expect(dataOf(changed).recipient).toMatchObject({ lat: 21.025, lng: 105.85 });
      expect(dataOf(changed).fee).toMatchObject({ amount_vnd: 15000 });
      const accepted = await asShipper(shipper, 'POST', `/driver/deliveries/${delivery.delivery_id}/accept`, {});
      expect(accepted.status).toBe(200);
      expect(dataOf(accepted).fee).toMatchObject({ amount_vnd: 15000 });
      expect(dataOf(await asCustomer(alice, 'GET', customerPath)).fee).toMatchObject({ amount_vnd: 15000 });
    } finally {
      routeKm = 2.5;
    }
  });

  it('sends an offer card and push to an eligible shipper for a CUSTOMER delivery with no shop', async () => {
    const shipper = await newShipper(app, drivers);
    const token = randomUUID();
    expect((await asShipper(shipper, 'PUT', '/notifications/push-token', { provider: 'FCM', token })).status).toBe(200);
    const delivery = await authorizationDelivery();
    const { rows } = await app.pool.query<Omit<OutboxPublishEvent, 'occurredAt'> & { occurredAt: Date }>(
      `SELECT event_id AS "eventId", event_type AS "eventType", event_schema_version AS "eventSchemaVersion",
              resource_type AS "resourceType", resource_id AS "resourceId", resource_version::int AS "resourceVersion",
              occurred_at AS "occurredAt", payload, 1 AS "attemptCount"
         FROM app.outbox_events
        WHERE resource_id = $1 AND event_type = 'delivery.changed.v1' AND payload->>'change' = 'created'`,
      [delivery.delivery_id],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.payload).toMatchObject({ source: 'CUSTOMER', shop_id: null });
    const event = { ...row, occurredAt: row.occurredAt.toISOString() };
    const consumer = app.running.app.get(NotificationEventService);
    await consumer.consume(event);
    const inbox = await asShipper(shipper, 'GET', '/notifications');
    expect(dataOf(inbox).items).toContainEqual(expect.objectContaining({ kind: 'NEW_OFFERS', title: 'Có đơn giao hàng mới' }));
    const pushes = app.running.app.get(PushDispatcher);
    while ((await pushes.runOnce()).claimed > 0) {  }
    expect(sent).toContainEqual(expect.objectContaining({ token, kind: 'NEW_OFFERS' }));

    for (const source of ['DIRECT', 'ORDER']) {
      const eventId = randomUUID();
      await consumer.consume({ ...event, eventId, payload: { ...event.payload, source } });
      expect((await app.pool.query('SELECT outcome FROM app.notification_consumed_events WHERE event_id = $1', [eventId])).rows).toEqual([{ outcome: 'INVALID_PAYLOAD' }]);
    }
  });

  it('#503 F1: an ended assignment only shows the status of an address change', async () => {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const path = `/driver/deliveries/${delivery.delivery_id}`;
    const accepted = await asShipper(shipper, 'POST', `${path}/accept`, {});
    expect(accepted.status).toBe(200);
    const change = await asCustomer(alice, 'POST', `/customers/me/deliveries/${delivery.delivery_id}/address-change-request`, {
      expected_version: dataOf(accepted).version, recipient_name: 'Updated recipient', recipient_phone: '0991234567',
      address_text: 'Updated dropoff', lat: 21.01, lng: 105.82,
    });
    expect(change.status).toBe(200);
    const active = dataOf(await asShipper(shipper, 'GET', path)) as Json;
    expect(active.address_change_request.new_recipient).toMatchObject({ phone: '0991234567', address_text: 'Updated dropoff' });
    expect((await asShipper(shipper, 'POST', `${path}/release`, { reason: 'Return test delivery', expected_version: active.version })).status).toBe(200);
    const ended = dataOf(await asShipper(shipper, 'GET', path)) as Json;
    expect(ended.address_change_request).toEqual({ status: 'EXPIRED' });
  });

  it('#503 F2: fee commands require visibility of the offer before assignment', async () => {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery(true);
    const path = `/driver/deliveries/${delivery.delivery_id}/fee`;
    expect((await asShipper(shipper, 'PUT', '/driver/location', { lat: 21.2, lng: 105.8, accuracy_m: 20 })).status).toBe(200);
    for (const [action, body] of [['agree', {}], ['skip', {}], ['counter', { amount_vnd: 28000 }]] as const) {
      expect(errorCode(await asShipper(shipper, 'POST', `${path}/${action}`, body))).toBe('DELIVERY_NOT_FOUND');
    }
    expect((await asShipper(shipper, 'PUT', '/driver/location', { lat: 21.001, lng: 105.8, accuracy_m: 20 })).status).toBe(200);
    expect((await asShipper(shipper, 'POST', `${path}/counter`, { amount_vnd: 28000 })).status).toBe(200);
  });

  it('#516 item 3: customer offers and saved retries use the public pickup service area, never free-form pickup text', async () => {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const path = `/driver/deliveries/${delivery.delivery_id}`;
    const accepted = await asShipper(shipper, 'POST', `${path}/accept`, {});
    expect(accepted.status).toBe(200);
    const feeKey = randomUUID();
    const proposeFee = () => asShipper(shipper, 'POST', `${path}/fee/counter`, { amount_vnd: 28000 }, feeKey);
    const proposed = await proposeFee();
    expect(proposed.status).toBe(200);
    expect(dataOf(proposed).dropoff_area_text).toBe('Phường Giao Cũ');
    const holding = await asShipper(shipper, 'GET', path);
    expect(holding.status).toBe(200);
    const released = await asShipper(shipper, 'POST', `${path}/release`, {
      reason: 'Return test delivery', expected_version: dataOf(holding).version,
    });
    expect(released.status).toBe(200);

    const updatedRecipient = {
      recipient_name: 'Updated recipient', recipient_phone: '0991234567',
      address_text: 'Tòa A, 24 Phố Huế, Phường Hai Bà Trưng', lat: delivery.recipient.lat, lng: delivery.recipient.lng,
    };
    const current = await asCustomer(alice, 'GET', `/customers/me/deliveries/${delivery.delivery_id}`);
    expect(current.status).toBe(200);
    const change = await asCustomer(alice, 'POST', `/customers/me/deliveries/${delivery.delivery_id}/address-change-request`, {
      expected_version: dataOf(current).version, ...updatedRecipient,
    });
    expect(change.status).toBe(200);
    expect(dataOf(change).recipient).toMatchObject({
      address_text: updatedRecipient.address_text, lat: updatedRecipient.lat, lng: updatedRecipient.lng,
    });

    const result = await asShipper(shipper, 'GET', '/driver/deliveries/offers');
    expect(result.status).toBe(200);
    const offer = (dataOf(result).offers as Json[]).find((item) => item.delivery_id === delivery.delivery_id);
    expect(offer).toMatchObject({
      eligible: true, shop: { area_text: pickupAreaName }, route_distance_m: 2500,
      dropoff_area_text: null, destination_known: true,
    });
    const payload = JSON.stringify(offer);
    expect(payload).not.toContain('gọi cửa sau');
    expect(payload).not.toContain('24 Phố Huế');
    expect(payload).not.toContain(updatedRecipient.recipient_phone);
    expect(payload).not.toContain(String(updatedRecipient.lat));
    expect(payload).not.toContain(String(updatedRecipient.lng));
    const replay = await proposeFee();
    expect(replay.status).toBe(200);
    expect(dataOf(replay).dropoff_area_text).toBeNull();
    expect(dataOf(replay).shop).toMatchObject({ area_text: pickupAreaName });
    expect(JSON.stringify(dataOf(replay))).not.toContain('gọi cửa sau');
  });

  it('#503 F3: a saved assignment response requires the same current assignment', async () => {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const path = `/driver/deliveries/${delivery.delivery_id}`;
    const key = randomUUID();
    const accepted = await asShipper(shipper, 'POST', `${path}/accept`, {}, key);
    expect(accepted.status).toBe(200);
    expect((await asShipper(shipper, 'POST', `${path}/accept`, {}, key)).status).toBe(200);
    expect((await asShipper(shipper, 'POST', `${path}/release`, { reason: 'Return test delivery', expected_version: dataOf(accepted).version })).status).toBe(200);
    expect(errorCode(await asShipper(shipper, 'POST', `${path}/accept`, {}, key))).toBe('DELIVERY_NOT_FOUND');
    expect((await asShipper(shipper, 'POST', `${path}/accept`, {})).status).toBe(200);
    expect(errorCode(await asShipper(shipper, 'POST', `${path}/accept`, {}, key))).toBe('DELIVERY_NOT_FOUND');
  });

  it('1. Customer creates direct courier delivery with full GPS pins (Standard fee)', async () => {
    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Nguyễn Văn Nhận',
      recipient_phone: '0987654321',
      pickup_address_text: '123 Đường Láng, Hà Nội',
      pickup_lat: 21.0005,
      pickup_lng: 105.8005,
      dropoff_address_text: '456 Cầu Giấy, Hà Nội',
      dropoff_lat: 21.0333,
      dropoff_lng: 105.7999,
      goods_description: 'Tài liệu hợp đồng',
      fee_payer: 'SENDER',
    });

    expect(res.status).toBe(201);
    const data = dataOf(res) as Json;
    expect(data.delivery_id).toBeDefined();
    createdDeliveryIds.push(data.delivery_id);

    expect(data.source).toBe('CUSTOMER');
    expect(data.state).toBe('waiting_driver');
    expect(data.fee.payer).toBe('SENDER');
    expect(data.fee.amount_vnd).toBe(10000);
    expect(data.recipient_pays_vnd).toBe(0);
    expect(data.cod_vnd).toBe(0);

    const dbRow = (await app.pool.query('SELECT source, shop_id, order_id, fee_payer, fee_mode, fee_vnd FROM app.deliveries WHERE delivery_id = $1::uuid', [data.delivery_id])).rows[0];
    expect(dbRow.source).toBe('CUSTOMER');
    expect(dbRow.shop_id).toBeNull();
    expect(dbRow.order_id).toBeNull();
    expect(dbRow.fee_payer).toBe('SENDER');
    expect(dbRow.fee_mode).toBe('STANDARD');
    expect(Number(dbRow.fee_vnd)).toBe(10000);
  });

  it('2. Customer creates delivery without GPS pins (requires agreed fee, sets fee_mode=AGREED)', async () => {
    const bad = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Trần Nhận Hàng',
      recipient_phone: '0912345678',
      pickup_address_text: 'Ngõ sâu không có GPS',
      dropoff_address_text: 'Hẻm nhỏ',
      goods_description: 'Quà tặng',
    });
    expect(bad.status).toBe(400);
    expect(errorCode(bad)).toBe('FEE_REQUIRED');

    const ok = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Trần Nhận Hàng',
      recipient_phone: '0912345678',
      pickup_address_text: 'Ngõ sâu không có GPS',
      dropoff_address_text: 'Hẻm nhỏ',
      goods_description: 'Quà sinh nhật',
      agreed_fee: { amount_vnd: 35000, reason_note: 'Khách tự đề xuất' },
    });
    expect(ok.status).toBe(201);
    const data = dataOf(ok) as Json;
    createdDeliveryIds.push(data.delivery_id);

    expect(data.fee.amount_vnd).toBe(35000);
    expect(data.fee.payer).toBe('SENDER');
    expect(data.pickup.lat).toBeNull();
    expect(data.recipient.lat).toBeNull();

    const dbRow = (await app.pool.query('SELECT fee_mode, fee_vnd FROM app.deliveries WHERE delivery_id = $1::uuid', [data.delivery_id])).rows[0];
    expect(dbRow.fee_mode).toBe('AGREED');
    expect(Number(dbRow.fee_vnd)).toBe(35000);
  });

  it('3. COD validation, recipient payment sum and limits', async () => {
    const overLimit = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Người Nhận',
      recipient_phone: '0912345678',
      dropoff_address_text: 'Địa chỉ',
      goods_description: 'Điện thoại xịn',
      cod_vnd: 15_000_000,
      agreed_fee: { amount_vnd: 50000 },
    });
    expect(overLimit.status).toBe(400);

    const invalidPayer = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Người Nhận',
      recipient_phone: '0912345678',
      dropoff_address_text: 'Địa chỉ',
      goods_description: 'Hàng hoá',
      fee_payer: 'SHOP',
      agreed_fee: { amount_vnd: 50000 },
    });
    expect(invalidPayer.status).toBe(400);

    const validCod = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Lê Văn COD',
      recipient_phone: '0933333333',
      pickup_address_text: 'Cửa hàng quần áo',
      dropoff_address_text: 'Nhà riêng',
      goods_description: 'Áo khoác',
      cod_vnd: 450_000,
      fee_payer: 'RECIPIENT',
      agreed_fee: { amount_vnd: 30000 },
    });
    expect(validCod.status).toBe(201);
    const codData = dataOf(validCod) as Json;
    createdDeliveryIds.push(codData.delivery_id);

    expect(codData.cod_vnd).toBe(450_000);
    expect(codData.fee.amount_vnd).toBe(30_000);
    expect(codData.fee.payer).toBe('RECIPIENT');
    expect(codData.recipient_pays_vnd).toBe(480_000);
  });

  it('4. Shipper accepts delivery; double accept race condition rejected', async () => {
    const s1 = await newShipper(app, drivers, 100_000);
    const s2 = await newShipper(app, drivers, 100_000);

    const deliveryRes = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Phạm Thị Thử',
      recipient_phone: '0944444444',
      pickup_address_text: 'Địa chỉ lấy thử race',
      dropoff_address_text: 'Địa chỉ thử race',
      goods_description: 'Bưu kiện',
      agreed_fee: { amount_vnd: 25000 },
    });
    expect(deliveryRes.status).toBe(201);
    const deliveryId = String((dataOf(deliveryRes) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const [res1, res2] = await Promise.all([
      asShipper(s1, 'POST', `/driver/deliveries/${deliveryId}/accept`, {}),
      asShipper(s2, 'POST', `/driver/deliveries/${deliveryId}/accept`, {}),
    ]);

    expect([res1.status, res2.status].sort()).toEqual([200, 409]);
    const winner = res1.status === 200 ? s1 : s2;
    const loser = res1.status === 200 ? s2 : s1;
    const winnerRes = res1.status === 200 ? res1 : res2;

    const assignments = await app.pool.query('SELECT driver_id, status FROM app.delivery_assignments WHERE delivery_id = $1::uuid', [deliveryId]);
    expect(assignments.rows).toHaveLength(1);
    expect(assignments.rows[0].driver_id).toBe(winner.driverId);
    expect(assignments.rows[0].status).toBe('ACTIVE');

    const loserWallet = await walletOf(app, loser);
    expect(loserWallet.held).toBe(0);

    const p = await asShipper(winner, 'POST', `/driver/deliveries/${deliveryId}/pickup`, { expected_version: (dataOf(winnerRes) as Json).version });
    await asShipper(winner, 'POST', `/driver/deliveries/${deliveryId}/complete`, { expected_version: (dataOf(p) as Json).version });
  });

  it('5. Full lifecycle: Pickup -> Complete -> Ledger Check (No COD in platform ledger)', async () => {
    const s = await newShipper(app, drivers, 100_000);

    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Đặng Hoàn Thành',
      recipient_phone: '0955555555',
      pickup_address_text: '789 Phố Lấy',
      dropoff_address_text: '789 Giải Phóng',
      goods_description: 'Đồng hồ đeo tay',
      cod_vnd: 500_000,
      fee_payer: 'RECIPIENT',
      agreed_fee: { amount_vnd: 20000 },
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const accepted = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/accept`, {});
    expect(accepted.status).toBe(200);
    const acceptedData = dataOf(accepted) as Json;

    const picked = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/pickup`, {
      expected_version: acceptedData.version,
    });
    expect(picked.status).toBe(200);

    const cancelTry = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/cancel`, {
      reason: 'Khách muốn hủy',
      expected_version: (dataOf(picked) as Json).version,
    });
    expect(cancelTry.status).toBeGreaterThanOrEqual(400);

    const completed = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/complete`, {
      expected_version: (dataOf(picked) as Json).version,
    });
    expect(completed.status).toBe(200);
    expect((dataOf(completed) as Json).state).toBe('completed');

    const ledgerRows = await app.pool.query(
      'SELECT delta_vnd, entry_kind FROM app.wallet_ledger_entries WHERE wallet_id = $1::uuid',
      [s.walletId],
    );
    for (const row of ledgerRows.rows) {
      expect(Math.abs(Number(row.delta_vnd))).not.toBe(500_000);
    }

    const { rows: events } = await app.pool.query<Omit<OutboxPublishEvent, 'occurredAt'> & { occurredAt: Date }>(
      `SELECT event_id AS "eventId", event_type AS "eventType", event_schema_version AS "eventSchemaVersion",
              resource_type AS "resourceType", resource_id AS "resourceId", resource_version::int AS "resourceVersion",
              occurred_at AS "occurredAt", payload, 1 AS "attemptCount"
         FROM app.outbox_events
        WHERE resource_id = $1 AND event_type = 'delivery.changed.v1' AND payload->>'change' IN ('accepted', 'picked_up', 'completed')
        ORDER BY resource_version`,
      [deliveryId],
    );
    const consumer = app.running.app.get(NotificationEventService);
    for (const event of events) {
      await consumer.consume({ ...event, occurredAt: event.occurredAt.toISOString() });
    }
    const inbox = (dataOf(await asCustomer(alice, 'GET', '/notifications')) as Json).items as Json[];
    const mine = inbox.filter((item) => JSON.stringify(item).includes(deliveryId));
    expect(mine.map((item) => item.kind).sort()).toEqual(['DELIVERY_ACCEPTED', 'DELIVERY_COMPLETED', 'DELIVERY_PICKED_UP']);
    const opened = await asCustomer(alice, 'POST', `/notifications/${mine[0]?.notification_id}/open`, {});
    expect(dataOf(opened)).toMatchObject({ target: { type: 'DELIVERY', id: deliveryId } });
  });

  it('6. Cancellation before pickup resets / terminates delivery cleanly', async () => {
    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Ngô Thử Hủy',
      recipient_phone: '0966666666',
      pickup_address_text: 'Cầu Giấy',
      dropoff_address_text: 'Cầu Diễn',
      goods_description: 'Bánh mỳ',
      agreed_fee: { amount_vnd: 20000 },
    });
    const delivery = dataOf(res) as Json;
    createdDeliveryIds.push(delivery.delivery_id);

    const cancelled = await asCustomer(alice, 'POST', `/customers/me/deliveries/${delivery.delivery_id}/cancel`, {
      reason: 'Tôi đổi ý không gửi nữa',
      expected_version: delivery.version,
    });
    expect(cancelled.status).toBe(200);
    expect((dataOf(cancelled) as Json).state).toBe('cancelled_by_merchant');
  });

  it('7. Access control: other customer cannot read or cancel someone elses delivery', async () => {
    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Bảo Mật',
      recipient_phone: '0977777777',
      pickup_address_text: 'Điểm lấy bí mật',
      dropoff_address_text: 'Bí mật',
      goods_description: 'Hàng riêng tư',
      agreed_fee: { amount_vnd: 20000 },
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const readTry = await asCustomer(bob, 'GET', `/customers/me/deliveries/${deliveryId}`);
    expect([403, 404]).toContain(readTry.status);

    const cancelTry = await asCustomer(bob, 'POST', `/customers/me/deliveries/${deliveryId}/cancel`, {
      reason: 'Phá hoại',
      expected_version: 1,
    });
    expect([403, 404]).toContain(cancelTry.status);
  });

  it('8b. OD-2: the tracking-link POST needs an Idempotency-Key; a retry returns the same link and revokes nothing; a new key issues a new link and revokes the old one', async () => {
    const created = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Nhận Khóa',
      recipient_phone: '0911223355',
      pickup_address_text: 'Điểm nhận hàng',
      dropoff_address_text: 'Điểm giao hàng',
      goods_description: 'Hàng mẫu',
      cod_vnd: 0,
      fee_payer: 'RECIPIENT',
      agreed_fee: { amount_vnd: 25000 },
    });
    const deliveryId = String((dataOf(created) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);
    const path = `/customers/me/deliveries/${deliveryId}/tracking-link`;
    const withKey = (key: string, bearer = alice.token) => app.call('POST', path, { bearer, headers: { 'idempotency-key': key } });

    const missing = await app.call('POST', path, { bearer: alice.token });
    expect([missing.status, errorCode(missing)]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);

    const key = randomUUID();
    const first = await withKey(key);
    expect(first.status).toBe(201);
    const retry = await withKey(key);
    expect([retry.status, dataOf(retry)]).toEqual([201, dataOf(first)]);
    const rows = () => app.pool.query<{ revoked: boolean }>('SELECT revoked FROM app.delivery_tracking_links WHERE delivery_id = $1::uuid', [deliveryId]);
    expect((await rows()).rows.map((r) => r.revoked)).toEqual([false]);
    expect((await app.call('GET', `/public/tracking/${String((dataOf(first) as Json).token)}`)).status).toBe(200);

    const reused = await app.call('POST', `/customers/me/deliveries/${randomUUID()}/tracking-link`, { bearer: alice.token, headers: { 'idempotency-key': key } });
    expect([reused.status, errorCode(reused)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);

    const raceKey = randomUUID();
    const [x, y] = await Promise.all([withKey(raceKey), withKey(raceKey)]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(dataOf(x)).toEqual(dataOf(y));
    expect((await rows()).rows).toHaveLength(2);

    const next = await withKey(randomUUID());
    expect(next.status).toBe(201);
    expect(String((dataOf(next) as Json).token)).not.toBe(String((dataOf(first) as Json).token));
    expect((await rows()).rows.filter((r) => !r.revoked)).toHaveLength(1);
    expect(((await app.call('GET', `/public/tracking/${String((dataOf(first) as Json).token)}`)).body as { data?: { status?: string } }).data?.status).toBe('EXPIRED');
  });

  it('8c. OD-2 review: two requests with DIFFERENT keys at the same time leave exactly one live link, and the replaced token is dead', async () => {
    const created = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Hai Khóa',
      recipient_phone: '0911223366',
      pickup_address_text: 'Điểm nhận hàng',
      dropoff_address_text: 'Điểm giao hàng',
      goods_description: 'Hàng mẫu',
      cod_vnd: 0,
      fee_payer: 'RECIPIENT',
      agreed_fee: { amount_vnd: 25000 },
    });
    const deliveryId = String((dataOf(created) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);
    const path = `/customers/me/deliveries/${deliveryId}/tracking-link`;
    const send = () => app.call('POST', path, { bearer: alice.token, headers: { 'idempotency-key': randomUUID() } });
    const holder = await app.pool.connect();
    let both: Promise<[Awaited<ReturnType<typeof send>>, Awaited<ReturnType<typeof send>>]>;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM app.deliveries WHERE delivery_id = $1::uuid FOR UPDATE', [deliveryId]);
      both = Promise.all([send(), send()]);
      await eventually(async () => {
        const waiting = await app.pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
        );
        return (waiting.rows[0]?.n ?? 0) >= 2;
      }, 'both requests wait for the delivery row');
    } finally {
      await holder.query('COMMIT');
      holder.release();
    }
    const [a, b] = await both;
    expect([a.status, b.status]).toEqual([201, 201]);
    const rows = await app.pool.query<{ revoked: boolean }>('SELECT revoked FROM app.delivery_tracking_links WHERE delivery_id = $1::uuid', [deliveryId]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.filter((r) => !r.revoked)).toHaveLength(1);
    const tokens = [String((dataOf(a) as Json).token), String((dataOf(b) as Json).token)];
    const statuses: string[] = [];
    for (const token of tokens) {
      statuses.push(String(((await app.call('GET', `/public/tracking/${token}`)).body as { data?: { status?: string } }).data?.status));
    }
    expect(statuses.filter((status) => status === 'EXPIRED')).toHaveLength(1);
    expect(statuses.filter((status) => status !== 'EXPIRED')).toHaveLength(1);
  });

  it('8. Public tracking link generation, security headers, dynamic data, map & revocation', async () => {
    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Nhận Tracking',
      recipient_phone: '0911223344',
      pickup_address_text: 'Điểm nhận hàng',
      dropoff_address_text: 'Điểm giao hàng',
      goods_description: 'Hàng mẫu <script>alert("xss")</script>',
      cod_vnd: 200_000,
      fee_payer: 'RECIPIENT',
      agreed_fee: { amount_vnd: 25000 },
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const linkRes = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/tracking-link`);
    expect(linkRes.status).toBe(201);
    const linkData = dataOf(linkRes) as Json;
    expect(linkData.token).toBeDefined();
    expect(linkData.tracking_url).toBeDefined();
    expect(String(linkData.tracking_url)).toMatch(/\/t\/[A-Za-z0-9_-]{22}$/);
    const token = String(linkData.token);
    expect(token).toHaveLength(22);

    const publicJson = await app.call('GET', `/public/tracking/${token}`);
    expect(publicJson.status).toBe(200);
    expect(publicJson.headers.get('cache-control')).toContain('no-store');
    expect(publicJson.headers.get('x-robots-tag')).toContain('noindex, nofollow');
    expect(publicJson.headers.get('referrer-policy')).toBe('strict-origin');

    const trackData = dataOf(publicJson) as Json;
    expect(trackData.status).toBe('ACTIVE');
    expect(trackData.state).toBe('waiting_driver');
    expect(trackData.cod_vnd).toBe(200_000);
    expect(trackData.recipient_pays_vnd).toBe(225_000);
    expect(trackData.location).toBeNull();

    const shortResponse = await fetch(`${app.running.baseUrl}/t/${token}`);
    expect(shortResponse.status).toBe(200);
    expect(await shortResponse.text()).toContain("L.map('map')");
    const htmlResponse = await fetch(`${app.running.baseUrl}/track/${token}`);
    expect(htmlResponse.status).toBe(200);
    const htmlText = await htmlResponse.text();
    expect(htmlText).not.toContain('<script>alert("xss")</script>');
    expect(htmlText).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(htmlText).toContain('unpkg.com/leaflet');
    expect(htmlText).toContain("L.map('map')");

    const toggleFail = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/tracking-link/toggle-location`, {
      share_location: true,
    });
    expect(toggleFail.status).toBe(409);

    const revoked = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/tracking-link/revoke`);
    expect(revoked.status).toBe(200);
    expect((dataOf(revoked) as Json).revoked).toBe(true);

    const deadJson = await app.call('GET', `/public/tracking/${token}`);
    expect(deadJson.status).toBe(200);
    expect((dataOf(deadJson) as Json).status).toBe('EXPIRED');
    expect((dataOf(deadJson) as Json).message).toContain('hết hiệu lực');
  });

  it('9. Customer reviews shipper on completed customer delivery (shop_id is NULL)', async () => {
    const s = await newShipper(app, drivers, 100_000);

    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Đánh Giá',
      recipient_phone: '0988776655',
      pickup_address_text: 'Hoàn Kiếm',
      dropoff_address_text: 'Đống Đa',
      goods_description: 'Tài liệu',
      agreed_fee: { amount_vnd: 20000 },
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const a = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/accept`, {});
    const p = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/pickup`, { expected_version: (dataOf(a) as Json).version });
    await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/complete`, { expected_version: (dataOf(p) as Json).version });

    const preReview = await asCustomer(alice, 'GET', `/customers/me/deliveries/${deliveryId}/review`);
    expect(preReview.status).toBe(200);
    expect((dataOf(preReview) as Json).shipper.can_review).toBe(true);

    const rateRes = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/review/shipper`, {
      stars: 5,
      comment: 'Tài xế giao rất nhanh và nhiệt tình',
    });
    expect(rateRes.status).toBe(201);
    const reviewData = dataOf(rateRes) as Json;
    expect(reviewData.review.review_id).toBeDefined();

    const dbReview = (
      await app.pool.query(
        'SELECT delivery_id, shop_id, order_id, reviewer_user_id, driver_id, stars, comment FROM app.reviews WHERE delivery_id = $1::uuid',
        [deliveryId],
      )
    ).rows[0];
    expect(dbReview).toMatchObject({
      delivery_id: deliveryId,
      shop_id: null,
      order_id: null,
      reviewer_user_id: alice.userId,
      driver_id: s.driverId,
      stars: 5,
      comment: 'Tài xế giao rất nhanh và nhiệt tình',
    });

    const postReview = await asCustomer(alice, 'GET', `/customers/me/deliveries/${deliveryId}/review`);
    expect(postReview.status).toBe(200);
    expect((dataOf(postReview) as Json).shipper.can_review).toBe(false);
  });

  it('10. Customer direct chat and complaint support for customer delivery', async () => {
    const s = await newShipper(app, drivers, 100_000);

    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Khiếu Nại',
      recipient_phone: '0977889900',
      pickup_address_text: 'Ba Đình',
      dropoff_address_text: 'Thanh Xuân',
      goods_description: 'Tranh ảnh dễ vỡ',
      agreed_fee: { amount_vnd: 20000 },
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/accept`, {});

    const chatSeat = await asCustomer(alice, 'GET', `/customers/me/deliveries/${deliveryId}/chat`);
    expect(chatSeat.status).toBe(200);
    const seatData = dataOf(chatSeat) as Json;
    expect(seatData.room.id).toBe(deliveryId);
    expect(seatData.room.open).toBe(true);

    const complaintRes = await asCustomer(alice, 'POST', '/customers/me/complaints', {
      category: 'SERVICE',
      delivery_id: deliveryId,
      body: 'Giao hàng trễ so với thỏa thuận ban đầu',
    });
    expect([201, 200]).toContain(complaintRes.status);
    const complaintData = dataOf(complaintRes) as Json;
    expect(complaintData.complaint.complaint_id).toBeDefined();

    const dbComplaint = (
      await app.pool.query('SELECT complaint_id, shop_id, delivery_id FROM app.complaints WHERE complaint_id = $1::uuid', [
        complaintData.complaint.complaint_id,
      ])
    ).rows[0];
    expect(dbComplaint.shop_id).toBeNull();
    expect(dbComplaint.delivery_id).toBe(deliveryId);
  });

  it('a courier address change waits for the assigned Shipper row before holding the delivery, the lock order of a pickup', async () => {
    const s = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const deliveryId = String(delivery.delivery_id);
    const accepted = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/accept`, {});
    expect(accepted.status).toBe(200);
    const version = Number((dataOf(accepted) as Json).version);
    const blocker = await app.pool.connect();
    let asked: Promise<ApiResponse>;
    try {
      await blocker.query('BEGIN');
      await blocker.query("SELECT 1 FROM app.drivers WHERE driver_id = (SELECT driver_id FROM app.delivery_assignments WHERE delivery_id = $1::uuid AND status = 'ACTIVE') FOR UPDATE", [deliveryId]);
      asked = asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/address-change-request`, {
        expected_version: version, recipient_name: 'An', recipient_phone: '0912345678', dropoff_address_text: '99 Đường Xa', dropoff_lat: 21.012, dropoff_lng: 105.821,
      });
      await eventually(async () => (await rowLockWaitersRunning(app.pool, '%')) >= 1, 'the request waits');
      await blocker.query('SELECT 1 FROM app.deliveries WHERE delivery_id = $1::uuid FOR UPDATE NOWAIT', [deliveryId]);
      await blocker.query('COMMIT');
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
    }
    expect((await asked).status).toBeLessThan(300);
  });

  it('11. Customer receives shipper counter fee and accepts it before assignment', async () => {
    const s = await newShipper(app, drivers, 100_000);

    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Đàm Phán',
      recipient_phone: '0912345678',
      pickup_address_text: 'Điểm lấy hàng',
      dropoff_address_text: 'Điểm trả hàng',
      goods_description: 'Giấy tờ',
      agreed_fee: { amount_vnd: 20000 },
      fee_payer: 'SENDER',
    });
    expect(res.status).toBe(201);
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const counterRes = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/fee/counter`, {
      amount_vnd: 28000,
    });
    expect(counterRes.status).toBe(200);

    const detailRes = await asCustomer(alice, 'GET', `/customers/me/deliveries/${deliveryId}`);
    expect(detailRes.status).toBe(200);
    const d = dataOf(detailRes) as Json;
    expect(d.fee.status).toBe('AWAITING_CUSTOMER');
    expect(d.can.decide_fee).toBe(true);
    expect(d.fee_decision.counter_vnd).toBe(28000);
    expect(d.assignment).toBeNull();
    expect(d.shipper).toMatchObject({ name: expect.any(String), plate_number: expect.any(String), accepted_at: null });
    const list = await asCustomer(alice, 'GET', '/customers/me/deliveries');
    expect(list.status).toBe(200);
    expect(dataOf(list).deliveries).toContainEqual(expect.objectContaining({
      delivery_id: deliveryId, assignment: null, shipper: d.shipper, fee_decision: d.fee_decision,
    }));

    const otherAmount = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/fee/counter-accept`, {
      expected_version: d.version, expected_fee_vnd: 25000,
    });
    expect([otherAmount.status, errorCode(otherAmount)]).toEqual([409, 'VERSION_CONFLICT']);
    const acceptRes = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/fee/counter-accept`, {
      expected_version: d.version, expected_fee_vnd: 28000,
    });
    expect(acceptRes.status).toBe(200);
    const acceptedData = dataOf(acceptRes) as Json;
    expect(acceptedData.fee.status).toBe('FINAL');
    expect(acceptedData.fee.amount_vnd).toBe(28000);
  });

  it('a refused counter replaced by another Shipper at the same amount cannot be accepted from the earlier screen', async () => {
    const first = await newShipper(app, drivers, 100_000);
    const second = await newShipper(app, drivers, 100_000);
    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Màn Cũ',
      recipient_phone: '0912345678',
      pickup_address_text: 'Điểm lấy hàng 3',
      dropoff_address_text: 'Điểm trả hàng 3',
      goods_description: 'Giấy tờ',
      agreed_fee: { amount_vnd: 20000 },
      fee_payer: 'SENDER',
    });
    const path = `/customers/me/deliveries/${String((dataOf(res) as Json).delivery_id)}`;
    createdDeliveryIds.push(String((dataOf(res) as Json).delivery_id));
    const driverPath = `/driver/deliveries/${String((dataOf(res) as Json).delivery_id)}/fee/counter`;

    expect((await asShipper(first, 'POST', driverPath, { amount_vnd: 28000 })).status).toBe(200);
    const seen = dataOf(await asCustomer(alice, 'GET', path)) as Json;
    expect((await asCustomer(alice, 'POST', `${path}/fee/counter-reject`, { expected_version: seen.version })).status).toBe(200);
    expect((await asShipper(second, 'POST', driverPath, { amount_vnd: 28000 })).status).toBe(200);

    const stale = await asCustomer(alice, 'POST', `${path}/fee/counter-accept`, { expected_version: seen.version, expected_fee_vnd: 28000 });
    expect([stale.status, errorCode(stale)]).toEqual([409, 'VERSION_CONFLICT']);
    const fresh = dataOf(await asCustomer(alice, 'GET', path)) as Json;
    expect((await asCustomer(alice, 'POST', `${path}/fee/counter-accept`, { expected_version: fresh.version, expected_fee_vnd: 28000 })).status).toBe(200);
  });

  it('another Shipper skipping the offer leaves the counter on the customer screen answerable', async () => {
    const first = await newShipper(app, drivers, 100_000);
    const second = await newShipper(app, drivers, 100_000);
    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Bỏ Qua',
      recipient_phone: '0912345678',
      pickup_address_text: 'Điểm lấy hàng 4',
      dropoff_address_text: 'Điểm trả hàng 4',
      goods_description: 'Giấy tờ',
      agreed_fee: { amount_vnd: 20000 },
      fee_payer: 'SENDER',
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);
    const path = `/customers/me/deliveries/${deliveryId}`;

    expect((await asShipper(first, 'POST', `/driver/deliveries/${deliveryId}/fee/counter`, { amount_vnd: 28000 })).status).toBe(200);
    const seen = dataOf(await asCustomer(alice, 'GET', path)) as Json;
    expect((await asShipper(second, 'POST', `/driver/deliveries/${deliveryId}/fee/skip`, {})).status).toBe(200);

    expect((await asCustomer(alice, 'POST', `${path}/fee/counter-accept`, { expected_version: seen.version, expected_fee_vnd: 28000 })).status).toBe(200);
  });

  it('12. Customer rejects shipper counter fee', async () => {
    const s = await newShipper(app, drivers, 100_000);

    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách Từ Chối',
      recipient_phone: '0912345679',
      pickup_address_text: 'Điểm lấy hàng 2',
      dropoff_address_text: 'Điểm trả hàng 2',
      goods_description: 'Quần áo',
      agreed_fee: { amount_vnd: 22000 },
      fee_payer: 'SENDER',
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/fee/counter`, {
      amount_vnd: 35000,
    });

    const detailRes = await asCustomer(alice, 'GET', `/customers/me/deliveries/${deliveryId}`);
    const d = dataOf(detailRes) as Json;
    expect(d.can.decide_fee).toBe(true);

    const rejectRes = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/fee/counter-reject`, {
      expected_version: d.version,
    });
    expect(rejectRes.status).toBe(200);
    const rejectedData = dataOf(rejectRes) as Json;
    expect(rejectedData.fee.amount_vnd).toBe(22000);
  });

  async function courierWithFeeRevision() {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const id = String(delivery.delivery_id);
    const customerPath = `/customers/me/deliveries/${id}`;
    const shipperPath = `/driver/deliveries/${id}`;
    const originalFee = Number(delivery.fee.amount_vnd);
    expect((await asShipper(shipper, 'POST', `${shipperPath}/accept`, {})).status).toBe(200);
    expect((await asShipper(shipper, 'POST', `${shipperPath}/fee/counter`, { amount_vnd: originalFee + 3_000 })).status).toBe(200);
    const detail = dataOf(await asCustomer(alice, 'GET', customerPath)) as Json;
    expect(detail.can.decide_fee).toBe(true);
    return { id, customerPath, shipperPath, shipper, originalFee, version: detail.version };
  }

  it('#506 item 3: refusing the current courier’s fee revision ends the assignment and releases commission', async () => {
    const { id, customerPath, shipperPath, shipper, originalFee, version } = await courierWithFeeRevision();
    const held = await walletOf(app, shipper);
    expect(held.held).toBeGreaterThan(0);

    const response = await asCustomer(alice, 'POST', `${customerPath}/fee/counter-reject`, { expected_version: version });
    expect(response.status).toBe(200);
    const rejected = dataOf(response) as Json;
    expect(rejected).toMatchObject({ state: 'waiting_driver', assignment: null, fee: { amount_vnd: originalFee } });
    expect((await app.pool.query('SELECT status FROM app.delivery_assignments WHERE delivery_id = $1', [id])).rows).toEqual([{ status: 'CANCELLED_BY_SYSTEM' }]);
    expect(await walletOf(app, shipper)).toEqual({ balance: held.balance, held: 0 });
    expect((await app.pool.query("SELECT 1 FROM app.delivery_events WHERE delivery_id = $1 AND event_type = 'delivery.fee_counter_rejected_released'", [id])).rowCount).toBe(1);
    expect(errorCode(await asShipper(shipper, 'POST', `${shipperPath}/pickup`, { expected_version: rejected.version }))).toBe('DELIVERY_NOT_FOUND');
  });

  it('#506 item 2: after cancelling a courier with a pending fee revision, both fee decisions are refused', async () => {
    const { customerPath, originalFee, version } = await courierWithFeeRevision();
    const cancellation = await asCustomer(alice, 'POST', `${customerPath}/cancel`, { expected_version: version, reason: 'Customer cancelled' });
    expect(cancellation.status).toBe(200);
    const cancelled = dataOf(cancellation) as Json;
    for (const action of ['accept', 'reject']) {
      const decision = await asCustomer(alice, 'POST', `${customerPath}/fee/counter-${action}`, { expected_version: cancelled.version });
      expect([decision.status, errorCode(decision)]).toEqual([409, 'DELIVERY_STATE_CONFLICT']);
    }
    expect(dataOf(await asCustomer(alice, 'GET', customerPath))).toMatchObject({
      state: 'cancelled_by_merchant', fee: { amount_vnd: originalFee }, fee_decision: null, can: { decide_fee: false },
    });
  });

  it('#506 item 7: the consumer notifies the assigned shipper from a real customer cancellation event without a shop', async () => {
    const shipper = await newShipper(app, drivers, 100_000);
    const delivery = await authorizationDelivery();
    const id = String(delivery.delivery_id);
    const accepted = await asShipper(shipper, 'POST', `/driver/deliveries/${id}/accept`, {});
    expect(accepted.status).toBe(200);
    const assignment = dataOf(accepted) as Json;
    const cancelled = await asCustomer(alice, 'POST', `/customers/me/deliveries/${id}/cancel`, {
      expected_version: assignment.version,
      reason: 'Customer cancelled',
    });
    expect(cancelled.status).toBe(200);

    const { rows } = await app.pool.query<Omit<OutboxPublishEvent, 'occurredAt'> & { occurredAt: Date }>(
      `SELECT event_id AS "eventId", event_type AS "eventType", event_schema_version AS "eventSchemaVersion",
              resource_type AS "resourceType", resource_id AS "resourceId", resource_version::int AS "resourceVersion",
              occurred_at AS "occurredAt", payload, 1 AS "attemptCount"
         FROM app.outbox_events
        WHERE resource_id = $1 AND event_type = 'delivery.changed.v1' AND payload->>'change' = 'cancelled_by_customer'`,
      [id],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.payload).toMatchObject({
      source: 'CUSTOMER', shop_id: null, order_id: null, driver_id: shipper.driverId, assignment_id: expect.any(String),
    });
    const event = { ...row, occurredAt: row.occurredAt.toISOString() };
    const consumer = app.running.app.get(NotificationEventService);
    const outcomeOf = async (eventId: string) =>
      (await app.pool.query('SELECT outcome FROM app.notification_consumed_events WHERE event_id = $1', [eventId])).rows;

    await consumer.consume(event);
    expect(await outcomeOf(event.eventId)).toEqual([{ outcome: 'OK' }]);
    expect((await app.pool.query(
      'SELECT recipient_user_id, app, kind, target_type, target_id FROM app.notifications WHERE source_event_id = $1',
      [event.eventId],
    )).rows).toEqual([{ recipient_user_id: shipper.userId, app: 'SHIP', kind: 'DELIVERY_CANCELLED', target_type: 'DELIVERY', target_id: id }]);

    const orderEventId = randomUUID();
    await consumer.consume({ ...event, eventId: orderEventId, payload: { ...event.payload, source: 'ORDER', order_id: randomUUID() } });
    expect(await outcomeOf(orderEventId)).toEqual([{ outcome: 'INVALID_PAYLOAD' }]);
  });

  it('#506 item 2: a failed delivery version update rolls back the courier fee decision', async () => {
    const { customerPath, originalFee, version } = await courierWithFeeRevision();
    const deliveries = app.running.app.get(DeliveryRepository);
    const update = jest.spyOn(deliveries, 'update').mockResolvedValueOnce(undefined);
    try {
      const decision = await asCustomer(alice, 'POST', `${customerPath}/fee/counter-accept`, { expected_version: version });
      expect([decision.status, errorCode(decision)]).toEqual([409, 'VERSION_CONFLICT']);
      expect(update).toHaveBeenCalledTimes(1);
    } finally {
      update.mockRestore();
    }
    expect(dataOf(await asCustomer(alice, 'GET', customerPath))).toMatchObject({
      version, fee: { amount_vnd: originalFee }, fee_decision: { counter_vnd: originalFee + 3_000 }, can: { decide_fee: true },
    });
  });

  it('13. GPS enables live tracking, only the owner can manage the link, and an ended delivery cannot create a link', async () => {
    const s = await newShipper(app, drivers, 100_000);

    const res = await asCustomer(alice, 'POST', '/customers/me/deliveries', {
      recipient_name: 'Khách GPS Live',
      recipient_phone: '0911002200',
      pickup_address_text: 'Điểm lấy có GPS',
      pickup_lat: 21.0005,
      pickup_lng: 105.8005,
      dropoff_address_text: 'Điểm giao có GPS',
      dropoff_lat: 21.0333,
      dropoff_lng: 105.8000,
      goods_description: 'Hàng điện tử',
      agreed_fee: { amount_vnd: 25000 },
      fee_payer: 'SENDER',
    });
    const deliveryId = String((dataOf(res) as Json).delivery_id);
    createdDeliveryIds.push(deliveryId);

    const linkRes = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/tracking-link`);
    expect(linkRes.status).toBe(201);
    const token = String((dataOf(linkRes) as Json).token);

    const toggleOn = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/tracking-link/toggle-location`, {
      share_location: true,
    });
    expect(toggleOn.status).toBe(200);
    expect(dataOf(toggleOn)).toEqual({ has_active_link: true, share_location: true });
    expect(dataOf(await asCustomer(alice, 'GET', `/customers/me/deliveries/${deliveryId}/tracking-link`))).toEqual(dataOf(toggleOn));

    const otherShipper = await newShipper(app, drivers, 100_000);
    const otherShop = await createShopOwner(app);
    const linkPath = `/customers/me/deliveries/${deliveryId}/tracking-link`;
    const linkRows = async () => (await app.pool.query(
      'SELECT tracking_id, share_location, revoked FROM app.delivery_tracking_links WHERE delivery_id = $1::uuid',
      [deliveryId],
    )).rows;
    const linksBefore = await linkRows();
    const operations = [
      { method: 'GET', suffix: '' },
      { method: 'POST', suffix: '' },
      { method: 'POST', suffix: '/toggle-location', body: { share_location: false } },
      { method: 'POST', suffix: '/revoke' },
    ] as const;
    const outsiders = [
      { bearer: bob.token, refusal: [404, 'DELIVERY_NOT_FOUND'] },
      { bearer: otherShop.token, refusal: [404, 'DELIVERY_NOT_FOUND'] },
      { bearer: otherShipper.token, refusal: [403, 'ROLE_NOT_AVAILABLE'] },
    ];
    for (const { bearer, refusal } of outsiders) {
      for (const { method, suffix, ...options } of operations) {
        const denied = await app.call(method, linkPath + suffix, { ...options, bearer, headers: { 'idempotency-key': randomUUID() } });
        expect([denied.status, errorCode(denied)]).toEqual(refusal);
      }
    }
    expect(await linkRows()).toEqual(linksBefore);

    const accepted = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/accept`, {});
    expect(accepted.status).toBe(200);

    const locRes = await app.call('PUT', '/driver/location', {
      bearer: s.token,
      body: {
        lat: 21.0300,
        lng: 105.8200,
        accuracy_m: 10,
      },
    });
    expect(locRes.status).toBe(200);

    const publicTrack = await app.call('GET', `/public/tracking/${token}`);
    expect(publicTrack.status).toBe(200);
    const trackData = dataOf(publicTrack) as Json;
    expect(trackData.location).toBeDefined();
    expect(trackData.location.lat).toBe(21.0300);

    const picked = await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/pickup`, {
      expected_version: (dataOf(accepted) as Json).version,
    });
    expect(picked.status).toBe(200);

    const fresh = await newShipper(app, drivers, 100_000);
    await app.pool.query(
      `INSERT INTO app.shipper_latest_locations (driver_id, lat, lng, recorded_at)
       VALUES ($1::uuid, 21, 105, now() - interval '8 days'), ($2::uuid, 21, 105, now() - interval '6 days')
       ON CONFLICT (driver_id) DO UPDATE SET recorded_at = EXCLUDED.recorded_at`,
      [otherShipper.driverId, fresh.driverId],
    );
    await app.pool.query(
      "UPDATE app.shipper_latest_locations SET recorded_at = now() - interval '8 days' WHERE driver_id = $1::uuid",
      [s.driverId],
    );
    expect(await app.running.app.get(ShipperLocationJanitor).runOnce()).toBeGreaterThanOrEqual(1);
    const locations = await app.pool.query<{ driver_id: string }>(
      'SELECT driver_id FROM app.shipper_latest_locations WHERE driver_id = ANY($1::uuid[])',
      [[s.driverId, otherShipper.driverId, fresh.driverId]],
    );
    expect(locations.rows.map((row) => row.driver_id).sort()).toEqual([s.driverId, fresh.driverId].sort());

    await asShipper(s, 'POST', `/driver/deliveries/${deliveryId}/complete`, {
      expected_version: (dataOf(picked) as Json).version,
    });

    const expiredTrack = await app.call('GET', `/public/tracking/${token}`);
    expect(expiredTrack.status).toBe(200);
    expect((dataOf(expiredTrack) as Json).status).toBe('EXPIRED');

    const lateLink = await asCustomer(alice, 'POST', `/customers/me/deliveries/${deliveryId}/tracking-link`);
    expect(lateLink.status).toBe(409);
  });
});
