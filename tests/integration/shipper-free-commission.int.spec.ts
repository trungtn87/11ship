import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { M14_ROUTING } from '../../apps/backend/src/orders-delivery/delivery/m14-route-client';
import { m14RouteAnswer } from './support/m14-fake-route';
import { ApiResponse, AuthApp, countRows, dataOf, errorCode, obtainProof, PASSWORD, randomPhone, startAuthApp } from './support/auth-fixtures';
import { insertCommissionSource } from './support/delivery-fixtures';
import { createLegacyDirectDelivery } from './support/legacy-direct-delivery';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';

// SHIPPER_FREE_UNTIL (commission-free window) on the REAL Nest pipeline and PostgreSQL. The window is configured to end a little after the suite starts,
// so the in-window cases run first and the "after the window" cases wait for it to pass. Nothing else in the suite depends on the window.
// Commission 0 means no hold and no COMMISSION_DEBIT, and a Shipper with no money at all may be activated and receive orders during the window.

const TERMS = 'terms-20261114-v3';
const PRIVACY = 'privacy-20261114-v3';
const WEB_SHIP = { device_id: 'web-ship-free-0001', platform: 'WEB', app: 'SHIP' };
const WEB_FOOD = { device_id: 'web-food-free-0001', platform: 'WEB', app: 'FOOD' };
const tag = randomBytes(3).toString('hex').toUpperCase();
const WINDOW_MS = 40_000;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Shipper {
  readonly userId: string;
  readonly token: string;
  readonly driverId: string;
}

describe('Shipper commission-free window (SHIPPER_FREE_UNTIL)', () => {
  let app: AuthApp;
  let router: http.Server;
  let shop: ShopOwner;
  let untilMs: number;
  const drivers: string[] = [];
  let addedPolicy = false;

  beforeAll(async () => {
    untilMs = Date.now() + WINDOW_MS;
    router = http.createServer((request, response) => {
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(m14RouteAnswer(2.5, 420)));
    });
    await new Promise<void>((resolve) => router.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(router.address() as AddressInfo).port}`;
    app = await startAuthApp(
      {},
      { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY }, shipperFree: { untilMs } }, overrides: [{ provide: M14_ROUTING, useValue: { origin, timeoutMs: 3000 } }] },
    );
    shop = await createShopOwner(app);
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
    await cleanup();
    await app.close();
    await new Promise<void>((resolve) => router.close(() => resolve()));
  });

  /** Removes exactly the rows this suite created, with the user triggers lifted in one transaction (the application never deletes them). */
  async function cleanup(): Promise<void> {
    const client = await app.pool.connect();
    const tables = ['wallet_ledger_entries', 'wallet_holds', 'delivery_incidents', 'delivery_events', 'delivery_assignments', 'deliveries', 'driver_wallets', 'shipping_fee_agreement_events', 'shipping_fee_agreements', 'shipping_fee_policy_versions'];
    try {
      await client.query('BEGIN');
      for (const table of tables) {
        await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      }
      const mine = `SELECT delivery_id FROM app.deliveries WHERE shop_id = $1::uuid`;
      const wallets = `SELECT wallet_id FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])`;
      await client.query(`DELETE FROM app.wallet_ledger_entries WHERE wallet_id IN (${wallets})`, [drivers]);
      await client.query(`DELETE FROM app.wallet_holds WHERE wallet_id IN (${wallets})`, [drivers]);
      await client.query(`DELETE FROM app.delivery_incidents WHERE delivery_id IN (${mine})`, [shop.shopId]);
      await client.query(`DELETE FROM app.delivery_events WHERE delivery_id IN (${mine})`, [shop.shopId]);
      await client.query(`DELETE FROM app.shipping_fee_agreement_events WHERE agreement_id IN (SELECT agreement_id FROM app.shipping_fee_agreements WHERE delivery_id IN (${mine}))`, [shop.shopId]);
      await client.query(`DELETE FROM app.shipping_fee_agreements WHERE delivery_id IN (${mine})`, [shop.shopId]);
      await client.query(`DELETE FROM app.delivery_assignments WHERE delivery_id IN (${mine})`, [shop.shopId]);
      await client.query('DELETE FROM app.deliveries WHERE shop_id = $1::uuid', [shop.shopId]);
      await client.query('DELETE FROM app.shipper_latest_locations WHERE driver_id = ANY($1::uuid[])', [drivers]);
      await client.query('DELETE FROM app.driver_wallets WHERE driver_id = ANY($1::uuid[])', [drivers]);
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

  // ---- helpers -------------------------------------------------------------------------------------------------------------------

  const asShop = (method: 'GET' | 'POST', path: string, body?: unknown): Promise<ApiResponse> =>
    app.call(method, path, { bearer: shop.token, ...(method === 'POST' ? { headers: { 'idempotency-key': randomUUID() } } : {}), ...(body === undefined ? {} : { body }) });
  const asShipper = (s: Shipper, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<ApiResponse> =>
    app.call(method, path, { bearer: s.token, ...(method !== 'GET' ? { headers: { 'idempotency-key': randomUUID() } } : {}), ...(body === undefined ? {} : { body }) });

  /** An ACTIVE Shipper with NO wallet at all (no top-up, no money), fresh position near the shop, accepting switched OFF until the test turns it on. */
  async function newUnfundedShipper(): Promise<Shipper> {
    const phone = randomPhone();
    app.track(phone.normalized);
    const proof = await obtainProof(app, phone);
    const registered = await app.call('POST', '/client-auth/register', {
      headers: { 'idempotency-key': randomUUID() },
      body: { phone: phone.local, password: PASSWORD, verification_token: proof.proofToken, device: { ...WEB_FOOD }, full_name: `Shipper ${tag}`, consent: { terms_version: TERMS, privacy_version: PRIVACY } },
    });
    expect(registered.status).toBe(201);
    const userId = String(dataOf(registered).user_id);
    const loggedIn = await app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password: PASSWORD, device: { ...WEB_SHIP } } });
    expect(loggedIn.status).toBe(200);
    const token = String(dataOf(loggedIn).access_token);
    const created = await app.call('POST', '/onboarding/driver', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { full_name: `Shipper ${tag}`, plate_number: '59X1-123.45' } });
    expect(created.status).toBe(201);
    const driverId = String(dataOf(created).driver_id);
    await app.pool.query(`UPDATE app.drivers SET status = 'ACTIVE', accepting_deliveries = false, review_state = 'APPROVED' WHERE driver_id = $1::uuid`, [driverId]);
    await app.pool.query(
      `INSERT INTO app.driver_bank_accounts (driver_id, bank_code, bank_name, account_number, account_holder, verification_state, verified_by, verified_at, created_at, updated_at)
       VALUES ($1::uuid, 'VCB', 'Vietcombank', '0123456789', 'SHIPPER', 'VERIFIED', $2::uuid, now(), now(), now())`,
      [driverId, userId],
    );
    const selected = await app.call('POST', '/client-auth/context', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { context: 'DRIVER' } });
    expect(selected.status).toBe(200);
    drivers.push(driverId);
    const shipper: Shipper = { userId, token, driverId };
    const located = await asShipper(shipper, 'PUT', '/driver/location', { lat: 21.0005, lng: 105.8005, accuracy_m: 20 });
    expect([200, 204]).toContain(located.status);
    return shipper;
  }

  /** Test-only credit of available money (an administrative ADJUSTMENT_CREDIT, NOT a top-up), committed; the source gate is lifted only inside this transaction. */
  async function creditAvailable(driverId: string, amount: number): Promise<void> {
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ wallet_id: string }>('SELECT wallet_id FROM app.driver_wallets WHERE driver_id = $1::uuid', [driverId]);
      let walletId = existing.rows[0]?.wallet_id;
      if (walletId === undefined) {
        walletId = randomUUID();
        await client.query(`INSERT INTO app.driver_wallets (wallet_id, driver_id, balance_vnd, held_vnd, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, 0, 0, 1, now(), now())`, [walletId, driverId]);
      }
      await client.query('ALTER TABLE app.wallet_ledger_entries DISABLE TRIGGER wallet_ledger_a_source_gate');
      await client.query(`INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at) VALUES ($1::uuid, $2::uuid, 1, 'ADJUSTMENT_CREDIT', $3, $3, now())`, [randomUUID(), walletId, amount]);
      await client.query('UPDATE app.driver_wallets SET balance_vnd = $2, version = version + 1 WHERE wallet_id = $1::uuid', [walletId, amount]);
      // The deferred constraint triggers of the rows just written are fired NOW (balance and ledger chain agree), so no trigger event is pending when the
      // source gate comes back on. Enabling a trigger while events are pending is refused by PostgreSQL ('pending trigger events'). Never disable/enable
      // a trigger in a transaction that still has pending events.
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.wallet_ledger_entries ENABLE TRIGGER wallet_ledger_a_source_gate');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      await client.query('COMMIT');
      drivers.push(driverId);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function switchAccepting(s: Shipper, accepting: boolean): Promise<ApiResponse> {
    const version = (await app.pool.query<{ version: string }>('SELECT version::text AS version FROM app.drivers WHERE driver_id = $1::uuid', [s.driverId])).rows[0]?.version;
    return asShipper(s, 'POST', '/driver/me/accepting', { expected_version: Number(version), accepting });
  }

  async function newDelivery(): Promise<Json> {
    const id = await createLegacyDirectDelivery(app, shop, {
      recipient_name: 'Khách nhận',
      recipient_phone: '0912345678',
      dropoff_address_text: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
      dropoff_lat: 21.0,
      dropoff_lng: 105.82,
      goods_description: 'Hộp quà',
      goods_value_vnd: 200_000,
      paid_vnd: 0,
      fee_payer: 'CUSTOMER',
    });
    const read = await asShop('GET', `/shop/me/deliveries/${id}`);
    expect(read.status).toBe(200);
    return dataOf(read) as Json;
  }

  /** Picks up a held delivery, confirming the drop-off point and fee first when the delivery still waits for them (as the M07 suite does). */
  async function pickUp(s: Shipper, view: Json): Promise<ApiResponse> {
    let current = view;
    if (current.state === 'accepted') {
      const confirmed = await asShipper(s, 'POST', `/driver/deliveries/${current.delivery_id}/destination`, { expected_version: current.version, lat: 21.0, lng: 105.82, fee_vnd: 15_000 });
      if (confirmed.status === 200) {
        current = dataOf(confirmed) as Json;
      }
    }
    return asShipper(s, 'POST', `/driver/deliveries/${current.delivery_id}/pickup`, { expected_version: current.version });
  }

  async function assignmentsOf(deliveryId: string): Promise<Json[]> {
    return (await app.pool.query('SELECT assignment_id, status, commission_vnd::text AS commission_vnd, commission_policy, driver_id FROM app.delivery_assignments WHERE delivery_id = $1::uuid', [deliveryId])).rows as Json[];
  }

  const debitsOf = (driverId: string): Promise<number> =>
    countRows(app.pool, `SELECT 1 FROM app.wallet_ledger_entries l JOIN app.driver_wallets w ON w.wallet_id = l.wallet_id WHERE w.driver_id = $1::uuid`, [driverId]);
  const holdsOf = (driverId: string): Promise<number> =>
    countRows(app.pool, `SELECT 1 FROM app.wallet_holds h JOIN app.driver_wallets w ON w.wallet_id = h.wallet_id WHERE w.driver_id = $1::uuid`, [driverId]);

  // ---- in the window -------------------------------------------------------------------------------------------------------------

  let shipper: Shipper;
  let delivery: Json;
  let acceptedView: Json;

  it('an unfunded Shipper (no wallet, no top-up) can switch receiving orders on during the window', async () => {
    shipper = await newUnfundedShipper();
    const switched = await switchAccepting(shipper, true);
    expect([switched.status, switched.text.slice(0, 300)]).toEqual([200, switched.text.slice(0, 300)]);
  });

  // The funding rule is checked again on every paid acceptance after the window (Codex review of PR 522): money that is NOT a top-up does not satisfy it.
  let credited: Shipper;
  it('a Shipper with 1.000 VND available by an administrative credit (no top-up) switches receiving orders on during the window', async () => {
    credited = await newUnfundedShipper();
    await creditAvailable(credited.driverId, 1_000);
    const switched = await switchAccepting(credited, true);
    expect([switched.status, switched.text.slice(0, 300)]).toEqual([200, switched.text.slice(0, 300)]);
  });

  it('the window accepts a delivery with commission 0: no hold, no wallet entry, policy COMMISSION_FREE', async () => {
    delivery = await newDelivery();
    const accepted = await asShipper(shipper, 'POST', `/driver/deliveries/${delivery.delivery_id}/accept`, {});
    expect([accepted.status, accepted.text.slice(0, 300)]).toEqual([200, accepted.text.slice(0, 300)]);
    acceptedView = dataOf(accepted) as Json;
    const rows = await assignmentsOf(String(delivery.delivery_id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'ACTIVE', commission_vnd: '0', commission_policy: 'COMMISSION_FREE' });
    expect(await holdsOf(shipper.driverId)).toBe(0);
    expect(await debitsOf(shipper.driverId)).toBe(0);
  });

  it('database invariant: a zero-commission assignment without a hold is valid; the same assignment with a hold is refused; a positive commission without its hold is refused', async () => {
    const client = await app.pool.connect();
    const assertFor = (assignmentId: string) => client.query('SELECT app.m07_assert_delivery(a.delivery_id) FROM app.delivery_assignments a WHERE a.assignment_id = $1::uuid', [assignmentId]);
    try {
      await client.query('BEGIN');
      const free = await insertCommissionSource(client, { shopId: shop.shopId, userId: shop.userId, driverId: shipper.driverId, amountVnd: 0, outcome: 'ACTIVE' });
      await expect(assertFor(free)).resolves.toBeDefined();

      await client.query('SAVEPOINT positive_without_hold');
      const paid = await insertCommissionSource(client, { shopId: shop.shopId, userId: shop.userId, driverId: shipper.driverId, amountVnd: 1000, outcome: 'ACTIVE' });
      await expect(assertFor(paid)).rejects.toThrow(/DELIVERY_INVARIANT_VIOLATION/);
      await client.query('ROLLBACK TO SAVEPOINT positive_without_hold');

      // A hold on a zero-commission assignment is refused (the hold gate is lifted here only, so the invariant itself is what is tested).
      await client.query('ALTER TABLE app.wallet_holds DISABLE TRIGGER wallet_holds_a_source_gate');
      // Reuse the shipper's wallet when it already has one (driver_wallets_driver_uq allows one per driver).
      const existingWallet = await client.query<{ wallet_id: string }>('SELECT wallet_id FROM app.driver_wallets WHERE driver_id = $1::uuid', [shipper.driverId]);
      let walletId = existingWallet.rows[0]?.wallet_id;
      if (walletId === undefined) {
        walletId = randomUUID();
        await client.query(`INSERT INTO app.driver_wallets (wallet_id, driver_id, balance_vnd, held_vnd, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, 0, 0, 1, now(), now())`, [walletId, shipper.driverId]);
      }
      await client.query(
        `INSERT INTO app.wallet_holds (hold_id, wallet_id, purpose, amount_vnd, status, commission_assignment_id, withdrawal_id, version, created_at, updated_at, resolved_at)
         VALUES ($1::uuid, $2::uuid, 'COMMISSION', 1000, 'ACTIVE', $3::uuid, NULL, 1, now(), now(), NULL)`,
        [randomUUID(), walletId, free],
      );
      await client.query('SAVEPOINT zero_with_hold');
      await expect(assertFor(free)).rejects.toThrow(/DELIVERY_INVARIANT_VIOLATION/);
      await client.query('ROLLBACK TO SAVEPOINT zero_with_hold');

      // Positive control: a paid assignment WITH its exact hold satisfies the invariant as before.
      const paidHeld = await insertCommissionSource(client, { shopId: shop.shopId, userId: shop.userId, driverId: shipper.driverId, amountVnd: 1000, outcome: 'ACTIVE' });
      await client.query(
        `INSERT INTO app.wallet_holds (hold_id, wallet_id, purpose, amount_vnd, status, commission_assignment_id, withdrawal_id, version, created_at, updated_at, resolved_at)
         VALUES ($1::uuid, $2::uuid, 'COMMISSION', 1000, 'ACTIVE', $3::uuid, NULL, 1, now(), now(), NULL)`,
        [randomUUID(), walletId, paidHeld],
      );
      await expect(assertFor(paidHeld)).resolves.toBeDefined();
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('completing a commission-0 delivery in the window takes nothing: COMPLETED, no hold, no COMMISSION_DEBIT', async () => {
    const picked = await pickUp(shipper, acceptedView);
    expect([picked.status, picked.text.slice(0, 300)]).toEqual([200, picked.text.slice(0, 300)]);
    const afterPickup = dataOf(picked) as Json;
    const done = await asShipper(shipper, 'POST', `/driver/deliveries/${delivery.delivery_id}/complete`, { expected_version: afterPickup.version });
    expect([done.status, done.text.slice(0, 300)]).toEqual([200, done.text.slice(0, 300)]);
    const rows = await assignmentsOf(String(delivery.delivery_id));
    expect(rows[0]).toMatchObject({ status: 'COMPLETED', commission_vnd: '0', commission_policy: 'COMMISSION_FREE' });
    expect(await holdsOf(shipper.driverId)).toBe(0);
    expect(await debitsOf(shipper.driverId)).toBe(0);
  });

  it('giving a delivery back in the window is not an error: released, nothing held, nothing debited', async () => {
    const other = await newDelivery();
    const accepted = await asShipper(shipper, 'POST', `/driver/deliveries/${other.delivery_id}/accept`, {});
    expect([accepted.status, accepted.text.slice(0, 300)]).toEqual([200, accepted.text.slice(0, 300)]);
    const view = dataOf(accepted) as Json;
    const released = await asShipper(shipper, 'POST', `/driver/deliveries/${other.delivery_id}/release`, { reason: 'Xe hỏng', expected_version: view.version });
    expect([released.status, released.text.slice(0, 300)]).toEqual([200, released.text.slice(0, 300)]);
    expect(await holdsOf(shipper.driverId)).toBe(0);
    expect(await debitsOf(shipper.driverId)).toBe(0);
  });

  it('a delivery accepted in the window and completed AFTER the window ends keeps commission 0 and debits nothing', async () => {
    const late = await newDelivery();
    const accepted = await asShipper(shipper, 'POST', `/driver/deliveries/${late.delivery_id}/accept`, {});
    expect([accepted.status, accepted.text.slice(0, 300)]).toEqual([200, accepted.text.slice(0, 300)]);
    const view = dataOf(accepted) as Json;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, untilMs - Date.now()) + 300));
    const picked = await pickUp(shipper, view);
    expect([picked.status, picked.text.slice(0, 300)]).toEqual([200, picked.text.slice(0, 300)]);
    const done = await asShipper(shipper, 'POST', `/driver/deliveries/${late.delivery_id}/complete`, { expected_version: dataOf(picked).version });
    expect([done.status, done.text.slice(0, 300)]).toEqual([200, done.text.slice(0, 300)]);
    const rows = await assignmentsOf(String(late.delivery_id));
    expect(rows[0]).toMatchObject({ status: 'COMPLETED', commission_vnd: '0', commission_policy: 'COMMISSION_FREE' });
    expect(await debitsOf(shipper.driverId)).toBe(0);
  });

  // ---- after the window ----------------------------------------------------------------------------------------------------------

  it('after the window a Shipper who never topped up is refused a paid delivery (FUNDING_TOO_LOW through the eligibility check) even with 1.000 VND available; the switch stays on', async () => {
    expect(Date.now()).toBeGreaterThanOrEqual(untilMs);
    const fresh = await newDelivery();
    const accepted = await asShipper(credited, 'POST', `/driver/deliveries/${fresh.delivery_id}/accept`, {});
    expect(accepted.status).toBeGreaterThanOrEqual(400);
    expect(errorCode(accepted)).toBe('DELIVERY_NOT_ELIGIBLE');
    expect(await assignmentsOf(String(fresh.delivery_id))).toHaveLength(0);
    expect(await holdsOf(credited.driverId)).toBe(0);
    const row = await app.pool.query<{ accepting_deliveries: boolean }>('SELECT accepting_deliveries FROM app.drivers WHERE driver_id = $1::uuid', [credited.driverId]);
    expect(row.rows[0]?.accepting_deliveries).toBe(true);
  });

  it('after the window the old rule applies: an unfunded Shipper is refused as not ready and cannot accept', async () => {
    expect(Date.now()).toBeGreaterThanOrEqual(untilMs);
    await switchAccepting(shipper, false);
    const refused = await switchAccepting(shipper, true);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(errorCode(refused)).toBe('DRIVER_WALLET_NOT_READY');

    const fresh = await newDelivery();
    const accepted = await asShipper(shipper, 'POST', `/driver/deliveries/${fresh.delivery_id}/accept`, {});
    expect(accepted.status).toBeGreaterThanOrEqual(400);
    expect(await assignmentsOf(String(fresh.delivery_id))).toHaveLength(0);
    expect(await holdsOf(shipper.driverId)).toBe(0);
  });
});
