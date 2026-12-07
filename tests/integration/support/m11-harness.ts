import { m14RouteAnswer } from './m14-fake-route';
import { newDish } from './m10-fixtures';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { expect } from '@jest/globals';
import { FEEDBACK_ORDER_PORT, FeedbackOrderPort, OrderFact } from '../../../apps/backend/src/orders-delivery/feedback/feedback-order-port';
import { M14_ROUTING } from '../../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { TransactionContext } from '../../../apps/backend/src/platform/transaction/transaction-context';
import { TransactionManager } from '../../../apps/backend/src/platform/transaction/transaction-manager';
import { DeliveryRepository } from '../../../apps/backend/src/orders-delivery/delivery/delivery-repository';
import { DriverRepository } from '../../../apps/backend/src/orders-delivery/driver/driver-repository';
import { CommissionHoldService } from '../../../apps/backend/src/finance/wallet/commission-hold-service';
import { FakeOtpProvider } from '../../../apps/backend/src/accounts/auth/fake-otp-provider';
import { COMMISSION_ADJUSTMENT_PORT, CommissionAdjustmentPort, CommissionAdjustmentRequest, CommissionAdjustmentResult } from '../../../apps/backend/src/orders-delivery/feedback/feedback-finance-port';
import { ADMIN_SESSION_COOKIE } from '../../../apps/backend/src/admin/admin-auth/admin-auth-constants';
import { ADMIN_PASSWORD, AdminApp, adminData, AdminResponse, cookieFrom, loginStep, preauthCookies, rewindAcceptedStep, sessionCookies, startAdminApp, totpNow } from './admin-fixtures';
import { begin, ok, post } from './activation-fixtures';
import { api, ApiResponse, AuthApp, countRows, dataOf, obtainProof, PASSWORD, Phone, randomPhone, startAuthApp } from './auth-fixtures';
import { createInvitation, createPayload, systemSession, SystemSession } from './provisioning-fixtures';
import { NotificationRuntime } from '../../../apps/backend/src/notifications/notification-runtime';
import { createLegacyDirectDelivery } from './legacy-direct-delivery';
import { createShopOwner, ShopOwner } from './shop-management-fixtures';

// The world M11 is tested in: a REAL Nest pipeline and PostgreSQL, a real local M14 routing server, one shop, Shippers and customers that go through
// the real registration / login, and deliveries that go through the REAL M07 routes (accept, destination, pickup, complete; a failed one is old data). The ONE stand-in is the
// M10 order adapter (M10 is not built): a port bound in memory that answers like M10 will (an order belongs to the account that placed it).

export const TERMS = 'terms-20261114-v3';
export const PRIVACY = 'privacy-20261114-v3';
const WEB_SHIP = { device_id: 'web-ship-0011', platform: 'WEB', app: 'SHIP' };
const WEB_FOOD = { device_id: 'web-food-0011', platform: 'WEB', app: 'FOOD' };
export const tag = randomBytes(3).toString('hex').toUpperCase();
export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Shipper {
  readonly userId: string;
  readonly token: string;
  readonly driverId: string;
  readonly walletId: string;
}

export interface Customer {
  readonly userId: string;
  readonly token: string;
}

export interface StubOrder extends OrderFact {
  customerUserId: string;
}

/** A stand-in for the Orders port used by the suites that only need an Order to exist (the real M10 is exercised in m11-orders-real.int.spec.ts). */
export class StubOrders implements FeedbackOrderPort {
  readonly orders = new Map<string, StubOrder>();

  orderOfCustomer(_context: TransactionContext, orderId: string, customerUserId: string): Promise<OrderFact | undefined> {
    const order = this.orders.get(orderId);
    return Promise.resolve(order !== undefined && order.customerUserId === customerUserId ? order : undefined);
  }
}

export interface AdminLogin {
  readonly cookie: string;
  readonly csrf: string;
  readonly userId: string;
}

/** The M04 stand-in an Admin test binds when it needs to see what M11 does with each answer of the wallet package. */
export class StubFinance implements CommissionAdjustmentPort {
  integrated = true;
  answer: CommissionAdjustmentResult = { kind: 'POSTED' };
  readonly requests: CommissionAdjustmentRequest[] = [];

  post(_context: TransactionContext, request: CommissionAdjustmentRequest): Promise<CommissionAdjustmentResult> {
    this.requests.push(request);
    return Promise.resolve(this.answer);
  }
}

export class M11World {
  readonly drivers: string[] = [];
  readonly userIds: string[] = [];
  readonly stub = new StubOrders();
  private addedPolicy = false;

  admin: AdminApp | undefined;
  system: SystemSession | undefined;
  finance: StubFinance | undefined;

  private constructor(
    readonly app: AuthApp,
    private readonly router: http.Server,
    readonly shop: ShopOwner,
  ) {}

  /** With `admin`, the SAME application also serves the Administration web (a SYSTEM session is ready) and binds a controllable M04 stand-in. */
  static async start(options: { admin?: boolean; realFinance?: boolean } = {}): Promise<M11World> {
    const router = http.createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(2.5, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
    const stub = new StubOrders();
    const finance = new StubFinance();
    const overrides = [
      { provide: M14_ROUTING, useValue: { origin, timeoutMs: 3000 } },
      { provide: FEEDBACK_ORDER_PORT, useValue: stub },
      ...(options.admin === true && options.realFinance !== true ? [{ provide: COMMISSION_ADJUSTMENT_PORT, useValue: finance }] : []),
    ];
    const configOverride = { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } };
    let admin: AdminApp | undefined;
    let app: AuthApp;
    if (options.admin === true) {
      const provider = new FakeOtpProvider();
      admin = await startAdminApp({ activationDisabledTest: true, otpProvider: provider, configOverride, overrides });
      const running = admin.running;
      const base = admin;
      app = { running, config: base.config, provider, pool: base.pool, call: (method, path, o) => api(running.baseUrl, method, path, o), track: (phone) => base.track(phone), close: () => base.close() };
    } else {
      app = await startAuthApp({}, { relaxTimeouts: true, configOverride, overrides });
    }
    const shop = await createShopOwner(app);
    const world = new M11World(app, router, shop);
    world.userIds.push(shop.userId);
    (world as { stub: StubOrders }).stub = stub;
    if (admin !== undefined) {
      world.admin = admin;
      world.finance = options.realFinance === true ? undefined : finance;
      world.system = await systemSession(admin);
    }
    const existing = await app.pool.query('SELECT 1 FROM app.shipping_fee_policy_versions LIMIT 1');
    if ((existing.rowCount ?? 0) === 0) {
      await app.pool.query(
        `INSERT INTO app.shipping_fee_policy_versions (version_id, version_no, schema_version, tiers, applied_by, applied_at) VALUES ($1::uuid, 1, 2, $2::jsonb, $3::uuid, now())`,
        [randomUUID(), JSON.stringify([{ from_m: 0, to_m: 3000, fee_vnd: 10000 }, { from_m: 3000, to_m: 6000, fee_vnd: 15000 }, { from_m: 6000, to_m: 10000, fee_vnd: 20000 }]), shop.userId],
      );
      world.addedPolicy = true;
    }
    return world;
  }

  async close(): Promise<void> {
    try {
      await this.cleanup();
    } catch (error) {
      console.error('M11 cleanup failed:', error);
      throw error;
    } finally {
      await this.app.close();
      await new Promise<void>((resolve) => this.router.close(() => resolve()));
    }
  }

  /** Removes exactly the rows this suite created, in one transaction with the user triggers of those tables lifted (the application never deletes them). */
  private async cleanup(): Promise<void> {
    const client = await this.app.pool.connect();
    const m11 = ['complaint_adjustments', 'complaint_reconsiderations', 'complaint_attachments', 'complaint_messages', 'complaints', 'review_reply_history', 'review_replies', 'review_moderations', 'reviews'];
    const m07 = ['order_items', 'orders', 'wallet_ledger_entries', 'wallet_adjustments', 'wallet_holds', 'delivery_incidents', 'delivery_events', 'delivery_assignments', 'deliveries', 'driver_wallets', 'shipping_fee_agreement_events', 'shipping_fee_agreements', 'shipping_fee_policy_versions'];
    try {
      await client.query('BEGIN');
      for (const table of [...m11, ...m07]) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      const mine = `SELECT delivery_id FROM app.deliveries WHERE shop_id = $1::uuid`;
      const wallets = `SELECT wallet_id FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])`;
      const shopId = this.shop.shopId;
      for (const table of ['notification_pushes', 'notification_reminders', 'notification_offer_rounds', 'notifications', 'notification_settings', 'notification_push_tokens']) {
        const by = table === 'notification_reminders' || table === 'notification_offer_rounds' ? `delivery_id IN (${mine})` : `${table === 'notification_settings' || table === 'notification_push_tokens' ? 'user_id' : 'recipient_user_id'} = ANY($1::uuid[])`;
        await client.query(`DELETE FROM app.${table} WHERE ${by}`, by.includes('ANY') ? [this.userIds] : [shopId]);
      }
      // The test database holds only this suite's rows of these tables (other suites never write M11 rows): they are removed whole, children first.
      for (const table of ['complaint_adjustments', 'complaint_reconsiderations', 'complaint_attachments', 'complaint_messages', 'complaints', 'review_reply_history', 'review_replies', 'review_moderations', 'reviews']) {
        await client.query(`DELETE FROM app.${table}`);
      }
      await client.query(`DELETE FROM app.wallet_ledger_entries WHERE wallet_id IN (${wallets})`, [this.drivers]);
      await client.query(`DELETE FROM app.wallet_adjustments WHERE wallet_id IN (${wallets})`, [this.drivers]);
      await client.query(`DELETE FROM app.wallet_holds WHERE wallet_id IN (${wallets})`, [this.drivers]);
      await client.query(`DELETE FROM app.delivery_incidents WHERE delivery_id IN (${mine})`, [shopId]);
      await client.query(`DELETE FROM app.delivery_events WHERE delivery_id IN (${mine})`, [shopId]);
      await client.query(`DELETE FROM app.shipping_fee_agreement_events WHERE agreement_id IN (SELECT agreement_id FROM app.shipping_fee_agreements WHERE delivery_id IN (${mine}))`, [shopId]);
      await client.query(`DELETE FROM app.shipping_fee_agreements WHERE delivery_id IN (${mine})`, [shopId]);
      await client.query(`DELETE FROM app.delivery_assignments WHERE delivery_id IN (${mine})`, [shopId]);
      await client.query('DELETE FROM app.deliveries WHERE shop_id = $1::uuid', [shopId]);
      await client.query('DELETE FROM app.order_items WHERE order_id IN (SELECT order_id FROM app.orders WHERE shop_id = $1::uuid)', [shopId]);
      await client.query('DELETE FROM app.orders WHERE shop_id = $1::uuid', [shopId]);
      await client.query('DELETE FROM app.shipper_latest_locations WHERE driver_id = ANY($1::uuid[])', [this.drivers]);
      await client.query('DELETE FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])', [this.drivers]);
      if (this.addedPolicy) {
        await client.query('DELETE FROM app.shipping_fee_policy_versions');
      }
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      for (const table of [...m11, ...m07]) {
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

  // ---- the Administration (only when started with `admin`) ------------------------------------------------------------------------

  systemLogin(): AdminLogin {
    const system = this.system as SystemSession;
    return { cookie: system.login.cookie, csrf: system.login.csrf, userId: system.account.userId };
  }

  /** A new ADMIN with exactly these rights on the SHOP app, the DRIVER app or BOTH (view, review, lock), logged in. */
  async adminWith(app: 'DRIVER' | 'SHOP' | 'BOTH', rights: { review: boolean; lock?: boolean }): Promise<AdminLogin> {
    const admin = this.admin as AdminApp;
    const phone = randomPhone();
    admin.track(phone.normalized);
    const invitation = await createInvitation(admin, this.system as SystemSession, createPayload(phone.local, { full_name: `Quản trị ${tag}`, permissions: (app === 'BOTH' ? (['SHOP', 'DRIVER'] as const) : [app]).map((one) => ({ app: one, can_view: true, can_review_profile: rights.review, can_lock: rights.lock === true })) }));
    const token = invitation.link.split('#t=')[1] as string;
    const session = await begin(admin, { invitationId: invitation.invitationId, token, phone });
    ok(await post(admin, '/password', session, { password: ADMIN_PASSWORD }));
    const secret = String(adminData(ok(await post(admin, '/totp/enrollment', session))).secret);
    ok(await post(admin, '/complete', session, { code: totpNow(secret) }));
    const found = await admin.pool.query<{ user_id: string }>('SELECT user_id FROM app.users WHERE phone_normalized = $1', [phone.normalized]);
    const userId = (found.rows[0] as { user_id: string }).user_id;
    return this.#adminLogin({ phone, userId, secret });
  }

  async #adminLogin(who: { phone: Phone; userId: string; secret: string }): Promise<AdminLogin> {
    const admin = this.admin as AdminApp;
    const preauth = await loginStep(admin, { phone: who.phone, password: ADMIN_PASSWORD, userId: who.userId });
    await rewindAcceptedStep(admin, who.userId);
    const verified = await admin.call('POST', '/totp/verify', { body: { code: totpNow(who.secret) }, cookies: preauthCookies(preauth), csrf: preauth.csrf });
    if (verified.status !== 200) {
      throw new Error(`admin login failed: ${verified.status} ${verified.text}`);
    }
    return { cookie: String(cookieFrom(verified, ADMIN_SESSION_COOKIE)), csrf: String(adminData(verified).csrf_token), userId: who.userId };
  }

  adminGet(who: AdminLogin | undefined, path: string): Promise<AdminResponse> {
    return (this.admin as AdminApp).call('GET', path, { basePath: '/v1/admin', ...(who === undefined ? {} : { cookies: sessionCookies(who) }) });
  }

  async adminPost(who: AdminLogin, path: string, body: unknown, key: string = randomUUID()): Promise<AdminResponse> {
    const admin = this.admin as AdminApp;
    await admin.clearLimits();
    return admin.call('POST', path, { basePath: '/v1/admin', body, cookies: sessionCookies(who), csrf: who.csrf, headers: { 'idempotency-key': key } });
  }

  /** Drain the real M08 consumer, without silently stopping while earlier test events are still queued.
   * This is only a test harness: production dispatch limits and notification behavior stay unchanged.
   */
  async dispatch(): Promise<void> {
    const runtime = this.app.running.app.get(NotificationRuntime);
    for (let i = 0; i < 200; i += 1) {
      const summary = await runtime.dispatcher.dispatchOnce();
      if (summary.claimFailure !== undefined || summary.transitionErrors > 0 ||
          summary.retryScheduled > 0 || summary.deadAfterFailure > 0 || summary.timedOut > 0) {
        throw new Error(`M11 test outbox dispatch failed: ${JSON.stringify({
          claimFailure: summary.claimFailure,
          transitionErrors: summary.transitionErrors,
          retryScheduled: summary.retryScheduled,
          deadAfterFailure: summary.deadAfterFailure,
          timedOut: summary.timedOut,
        })}`);
      }
      if (summary.claimed === 0) {
        return;
      }
    }
    throw new Error('M11 test outbox still has claimable events after 200 passes');
  }


  #shopFood: string | undefined;

  /** The shop owner in the 11Food app (a client session with the SHOP hat): the inbox and the notification routes are client routes. */
  async shopFoodToken(): Promise<string> {
    if (this.#shopFood === undefined) {
      const loggedIn = await this.app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: this.shop.user.phone.local, password: PASSWORD, device: { ...WEB_FOOD } } });
      expect([loggedIn.status, loggedIn.text.slice(0, 200)]).toEqual([200, loggedIn.text.slice(0, 200)]);
      const token = String(dataOf(loggedIn).access_token);
      expect((await this.app.call('POST', '/client-auth/context', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { context: 'SHOP_OWNER' } })).status).toBe(200);
      this.#shopFood = token;
    }
    return this.#shopFood;
  }

  inbox = async (token: string, app: 'FOOD' | 'SHIP' = 'FOOD'): Promise<Json[]> => {
    void app;
    const response = await this.as(token, 'GET', '/notifications?limit=100');
    expect(response.status).toBe(200);
    return ((dataOf(response) as Json).items as Json[]) ?? [];
  };

  // ---- calls -----------------------------------------------------------------------------------------------------------------

  as(token: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key: string = randomUUID()): Promise<ApiResponse> {
    return this.app.call(method, path, { bearer: token, ...(method !== 'GET' ? { headers: { 'idempotency-key': key } } : {}), ...(body === undefined ? {} : { body }) });
  }

  /** The shop owner's session: the legacy one it was created with, or the 11Food session once the inbox needed it (a new login ends the older session). */
  asShop = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key?: string): Promise<ApiResponse> => this.as(this.#shopFood ?? this.shop.token, method, path, body, key);
  asShipper = (s: Shipper, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key?: string): Promise<ApiResponse> => this.as(s.token, method, path, body, key);
  asCustomer = (c: Customer, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key?: string): Promise<ApiResponse> => this.as(c.token, method, path, body, key);

  // ---- people ----------------------------------------------------------------------------------------------------------------

  private async register(device: Json, fullName: string): Promise<{ userId: string; phone: ReturnType<typeof randomPhone> }> {
    const phone = randomPhone();
    this.app.track(phone.normalized);
    const proof = await obtainProof(this.app, phone);
    const registered = await this.app.call('POST', '/client-auth/register', {
      headers: { 'idempotency-key': randomUUID() },
      body: { phone: phone.local, password: PASSWORD, verification_token: proof.proofToken, device: { ...device }, full_name: fullName, consent: { terms_version: TERMS, privacy_version: PRIVACY } },
    });
    expect(registered.status).toBe(201);
    const userId = String(dataOf(registered).user_id);
    this.userIds.push(userId);
    return { userId, phone };
  }

  async newCustomer(name = `Khách ${tag}`): Promise<Customer> {
    const { userId, phone } = await this.register(WEB_FOOD, name);
    const loggedIn = await this.app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password: PASSWORD, device: { ...WEB_FOOD } } });
    expect(loggedIn.status).toBe(200);
    return { userId, token: String(dataOf(loggedIn).access_token) };
  }

  /** An ACTIVE, accepting Shipper with a wallet, a ledger credit and a fresh position near the shop. */
  async newShipper(funds = 50_000): Promise<Shipper> {
    const { userId, phone } = await this.register(WEB_FOOD, `Shipper ${tag}`);
    const loggedIn = await this.app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password: PASSWORD, device: { ...WEB_SHIP } } });
    expect(loggedIn.status).toBe(200);
    const token = String(dataOf(loggedIn).access_token);
    const created = await this.app.call('POST', '/onboarding/driver', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { full_name: `Shipper ${tag}`, plate_number: '59X1-123.45' } });
    expect(created.status).toBe(201);
    const driverId = String(dataOf(created).driver_id);
    await this.app.pool.query(`UPDATE app.drivers SET status = 'ACTIVE', accepting_deliveries = true, review_state = 'APPROVED' WHERE driver_id = $1::uuid`, [driverId]);
    await this.app.pool.query(
      `INSERT INTO app.driver_bank_accounts (driver_id, bank_code, bank_name, account_number, account_holder, verification_state, verified_by, verified_at, created_at, updated_at)
       VALUES ($1::uuid, 'VCB', 'Vietcombank', '0123456789', 'SHIPPER', 'VERIFIED', $2::uuid, now(), now(), now())`,
      [driverId, userId],
    );
    const selected = await this.app.call('POST', '/client-auth/context', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { context: 'DRIVER' } });
    expect(selected.status).toBe(200);
    const walletId = await this.fund(driverId, funds);
    this.drivers.push(driverId);
    const shipper: Shipper = { userId, token, driverId, walletId };
    const located = await this.asShipper(shipper, 'PUT', '/driver/location', { lat: 21.0005, lng: 105.8005, accuracy_m: 20 });
    expect([200, 204]).toContain(located.status);
    return shipper;
  }

  /** Test-only funding: the money-in path is not under test here, so the Shipper gets one adjustment credit (the gate stays on) in ONE transaction. */
  private async fund(driverId: string, amount: number): Promise<string> {
    const client = await this.app.pool.connect();
    try {
      await client.query('BEGIN');
      const walletId = (await client.query<{ wallet_id: string }>('SELECT wallet_id::text FROM app.driver_wallets WHERE driver_id = $1::uuid', [driverId])).rows[0]?.wallet_id as string;
      await client.query('UPDATE app.drivers SET initial_funding_required = false WHERE driver_id = $1::uuid', [driverId]);
      // The funds come in through the adjustment gate itself (a REFUND with its own record), so no gate is lifted and the ledger rows stay real.
      const adjustmentId = randomUUID();
      await client.query(
        `INSERT INTO app.wallet_adjustments (adjustment_id, wallet_id, source_type, source_id, direction, amount_vnd, posted_by, created_at) VALUES ($1::uuid, $2::uuid, 'COMPLAINT', $3::uuid, 'REFUND_TO_SHIPPER', $4, $5::uuid, now())`,
        [adjustmentId, walletId, randomUUID(), amount, this.shop.userId],
      );
      await client.query(`INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, adjustment_id) VALUES ($1::uuid, $2::uuid, 1, 'ADJUSTMENT_CREDIT', $3, $3, now(), $4::uuid)`, [randomUUID(), walletId, amount, adjustmentId]);
      await client.query('UPDATE app.driver_wallets SET balance_vnd = $2, version = version + 1 WHERE wallet_id = $1::uuid', [walletId, amount]);
      await client.query('COMMIT');
      return walletId;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Test-only top-up of an existing wallet: one more adjustment credit through the same gate as the first funding, in ONE transaction (money-in itself is not under test). */
  async topUp(s: Shipper, amount: number): Promise<void> {
    const client = await this.app.pool.connect();
    try {
      await client.query('BEGIN');
      const wallet = (await client.query<{ balance_vnd: string }>('SELECT balance_vnd FROM app.driver_wallets WHERE wallet_id = $1::uuid FOR UPDATE', [s.walletId])).rows[0];
      const last = (await client.query<{ n: string }>('SELECT sequence_no::text AS n FROM app.wallet_ledger_entries WHERE wallet_id = $1::uuid ORDER BY sequence_no DESC LIMIT 1', [s.walletId])).rows[0];
      const balance = Number(wallet?.balance_vnd) + amount;
      const adjustmentId = randomUUID();
      await client.query(
        `INSERT INTO app.wallet_adjustments (adjustment_id, wallet_id, source_type, source_id, direction, amount_vnd, posted_by, created_at) VALUES ($1::uuid, $2::uuid, 'COMPLAINT', $3::uuid, 'REFUND_TO_SHIPPER', $4, $5::uuid, now())`,
        [adjustmentId, s.walletId, randomUUID(), amount, this.shop.userId],
      );
      await client.query(`INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, adjustment_id) VALUES ($1::uuid, $2::uuid, $3, 'ADJUSTMENT_CREDIT', $4, $5, now(), $6::uuid)`, [randomUUID(), s.walletId, Number(last?.n) + 1, amount, balance, adjustmentId]);
      await client.query('UPDATE app.driver_wallets SET balance_vnd = $2, version = version + 1 WHERE wallet_id = $1::uuid', [s.walletId, balance]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  wallet = async (s: Shipper): Promise<{ balance: number; held: number }> => {
    const row = (await this.app.pool.query<{ balance_vnd: string; held_vnd: string }>('SELECT balance_vnd, held_vnd FROM app.driver_wallets WHERE wallet_id = $1::uuid', [s.walletId])).rows[0];
    return { balance: Number(row?.balance_vnd), held: Number(row?.held_vnd) };
  };

  ledgerCount = (s: Shipper): Promise<number> => countRows(this.app.pool, 'SELECT 1 FROM app.wallet_ledger_entries WHERE wallet_id = $1::uuid', [s.walletId]);

  // ---- deliveries (the real M07 routes) --------------------------------------------------------------------------------------

  async newDelivery(over: Json = {}): Promise<Json> {
    // POST /shop/me/deliveries is closed (OD-5): the DIRECT delivery is built by the fixture.
    const id = await createLegacyDirectDelivery(this.app, this.shop, {
      recipient_name: 'Khách nhận',
      recipient_phone: '0912345678',
      dropoff_address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
      dropoff_lat: 21.0,
      dropoff_lng: 105.82,
      goods_description: 'Hộp quà',
      goods_value_vnd: 200_000,
      paid_vnd: 0,
      fee_payer: 'CUSTOMER',
      ...over,
    });
    // Read through the shop's current session (this.asShop), not the token the world was created with.
    const read = await this.asShop('GET', `/shop/me/deliveries/${id}`);
    expect([read.status, read.text.slice(0, 200)]).toEqual([200, read.text.slice(0, 200)]);
    return dataOf(read) as Json;
  }

  /** Accepts and picks up, leaving the delivery `delivering`. Returns the delivery id and its current version. */
  async deliver(s: Shipper, over: Json = {}): Promise<{ id: string; version: number }> {
    const delivery = await this.newDelivery(over);
    const accepted = await this.asShipper(s, 'POST', `/driver/deliveries/${delivery.delivery_id}/accept`, {});
    expect([accepted.status, accepted.text.slice(0, 300)]).toEqual([200, accepted.text.slice(0, 300)]);
    let current = dataOf(accepted) as Json;
    if (current.state === 'accepted') {
      const confirmed = await this.asShipper(s, 'POST', `/driver/deliveries/${delivery.delivery_id}/destination`, { expected_version: current.version, lat: 21.0, lng: 105.82, fee_vnd: 15_000 });
      if (confirmed.status === 200) {
        current = dataOf(confirmed) as Json;
      }
    }
    const picked = await this.asShipper(s, 'POST', `/driver/deliveries/${delivery.delivery_id}/pickup`, { expected_version: current.version });
    expect([picked.status, picked.text.slice(0, 300)]).toEqual([200, picked.text.slice(0, 300)]);
    return { id: String(delivery.delivery_id), version: Number((dataOf(picked) as Json).version) };
  }

  async completed(s: Shipper, over: Json = {}): Promise<string> {
    const run = await this.deliver(s, over);
    const done = await this.asShipper(s, 'POST', `/driver/deliveries/${run.id}/complete`, { expected_version: run.version });
    expect([done.status, done.text.slice(0, 300)]).toEqual([200, done.text.slice(0, 300)]);
    return run.id;
  }

  /**
   * A FAILED delivery. Since 2026-10-23 a Shipper can no longer report one (the route answers 403), so this reproduces data that already exists in the
   * database, with the very same primitives the removed command used: the assignment ends FAILED, the commission is given back, the goods incident opens.
   */
  async failed(s: Shipper, over: Json = {}): Promise<string> {
    const run = await this.deliver(s, over);
    const refused = await this.asShipper(s, 'POST', `/driver/deliveries/${run.id}/fail`, { expected_version: run.version, reason_code: 'RECIPIENT_UNREACHABLE', goods_condition: 'WITH_SHIPPER', note: 'Không liên lạc được' });
    expect(refused.status).toBe(403);
    const nest = this.app.running.app;
    const transactions = nest.get(TransactionManager, { strict: false });
    const deliveries = nest.get(DeliveryRepository, { strict: false });
    const drivers = nest.get(DriverRepository, { strict: false });
    const commission = nest.get(CommissionHoldService, { strict: false });
    await transactions.withTransaction(async (context) => {
      await drivers.lockById(context, s.driverId);
      const delivery = await deliveries.lockById(context, run.id);
      const assignment = await deliveries.lockActiveAssignment(context, run.id);
      if (delivery === undefined || assignment === undefined) {
        throw new Error('the delivery to fail is not running');
      }
      const reason = 'RECIPIENT_UNREACHABLE: Không liên lạc được';
      expect(await deliveries.endAssignment(context, assignment.assignmentId, assignment.version, 'FAILED', 'SHIPPER', reason)).toBe(true);
      expect((await commission.releaseCommission(context, assignment.assignmentId)).kind).not.toBe('conflict');
      expect(await deliveries.update(context, run.id, delivery.version, { state: 'failed', endedNow: true, endReason: reason })).toBeDefined();
      await deliveries.insertIncident(context, { incidentId: randomUUID(), deliveryId: run.id, assignmentId: assignment.assignmentId, driverId: s.driverId, reasonCode: 'RECIPIENT_UNREACHABLE', reasonNote: 'Không liên lạc được', goodsCondition: 'WITH_SHIPPER' });
    });
    return run.id;
  }

  /** A delivery the Shipper accepted and gave back before pickup (assignment CANCELLED_BY_SHIPPER; the delivery searches again). */
  async givenBack(s: Shipper): Promise<string> {
    const delivery = await this.newDelivery();
    const accepted = await this.asShipper(s, 'POST', `/driver/deliveries/${delivery.delivery_id}/accept`, {});
    expect(accepted.status).toBe(200);
    const released = await this.asShipper(s, 'POST', `/driver/deliveries/${delivery.delivery_id}/release`, { reason: 'Xe hỏng', expected_version: (dataOf(accepted) as Json).version });
    expect(released.status).toBe(200);
    return String(delivery.delivery_id);
  }

  private dishId: string | undefined;

  /** One dish of the shop, made through the product's own route, for the lines of the Order rows written by [linkToOrder]. */
  private async dish(): Promise<string> {
    this.dishId ??= (await newDish(this.app, this.shop.token, 'Món thử', 50_000)).itemId;
    return this.dishId;
  }

  /** Test-only: makes a finished DIRECT delivery the delivery of a stub order (M10 will create the link itself). */
  async linkToOrder(deliveryId: string, customer: Customer, over: Partial<StubOrder> = {}): Promise<StubOrder> {
    const orderId = randomUUID();
    let finishedOrder = true;
    const client = await this.app.pool.connect();
    try {
      await client.query('BEGIN');
      // M10 owns the Orders: a delivery of an Order points at a real row (FK). It is written here as the finished Order it stands for.
      const dish = await this.dish();
      finishedOrder = (await client.query<{ state: string }>('SELECT state FROM app.deliveries WHERE delivery_id = $1::uuid', [deliveryId])).rows[0]?.state === 'completed';
      const finished = finishedOrder;
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER USER');
      await client.query('ALTER TABLE app.order_items DISABLE TRIGGER USER');
      await client.query(
        `INSERT INTO app.orders (order_id, code, client_ref, customer_user_id, shop_id, status, shop_name, shop_phone, shop_address_text, recipient_name, recipient_phone, address_text,
           items_original_total_vnd, items_total_vnd, confirmed_at, ended_at, end_actor, end_reason, created_at, updated_at)
         VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6, 'Quán thử', '0900000000', 'Số 1', 'Người nhận', '0912345678', 'Số 2', 50000, 50000,
           now(), now(), 'SYSTEM', $7, now(), now())`,
        [orderId, `#${tag}${deliveryId.slice(0, 4)}`, randomUUID(), customer.userId, this.shop.shopId, finished ? 'COMPLETED' : 'NOT_COMPLETED', finished ? null : 'Giao không thành công'],
      );
      await client.query(
        `INSERT INTO app.order_items (line_id, order_id, line_no, menu_item_id, name, orig_unit_price_vnd, orig_quantity, unit_price_vnd, quantity, created_at)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, 'Món thử', 50000, 1, 50000, 1, now())`,
        [randomUUID(), orderId, dish],
      );
      await client.query('ALTER TABLE app.deliveries DISABLE TRIGGER deliveries_guard');
      await client.query(`UPDATE app.deliveries SET source = 'ORDER', order_id = $2::uuid WHERE delivery_id = $1::uuid`, [deliveryId, orderId]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER USER');
      await client.query('ALTER TABLE app.order_items ENABLE TRIGGER USER');
      await client.query('ALTER TABLE app.deliveries ENABLE TRIGGER deliveries_guard');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    const order: StubOrder = { orderId, code: `#${tag}${deliveryId.slice(0, 4)}`, shopId: this.shop.shopId, shopName: 'Quán thử', completed: finishedOrder, customerUserId: customer.userId, ...over };
    this.stub.orders.set(orderId, order);
    return order;
  }

  /** A stub order with no delivery (a food order the customer finished, or not). */
  newOrder(customer: Customer, over: Partial<StubOrder> = {}): StubOrder {
    const orderId = randomUUID();
    const order: StubOrder = { orderId, code: `#${tag}${orderId.slice(0, 4)}`, shopId: this.shop.shopId, shopName: 'Quán thử', completed: true, customerUserId: customer.userId, ...over };
    this.stub.orders.set(orderId, order);
    return order;
  }

  count = (sql: string, values: unknown[] = []): Promise<number> => countRows(this.app.pool, sql, values);
}

/** A 1x1 PNG: a real picture the signature check accepts. */
export const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
