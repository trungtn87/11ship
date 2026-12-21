import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { AccountReportReader } from '../../apps/backend/src/admin/admin-reports/account-report-reader';
import { AdminReportService } from '../../apps/backend/src/admin/admin-reports/admin-report-service';
import { Argon2idPasswordHasher } from '../../apps/backend/src/accounts/auth/password-hasher';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { TransactionManager } from '../../apps/backend/src/platform/transaction/transaction-manager';
import { ADMIN_PASSWORD, AdminApp, adminData, adminErrorCode, startAdminApp } from './support/admin-fixtures';
import { createActiveShopFor, createDriverFor, purgePhone, randomPhone } from './support/auth-fixtures';
import { ActivatedAdmin, activatedAdmin, changeGrant, getAs, permission, postAs, purgeDeliveriesOfShops, purgeExportJobs, purgeGrants } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';

const tag = randomBytes(3).toString('hex').toUpperCase();
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const DAY = 86_400_000;
const OFFSET = 7 * 3_600_000;
const vietnamDay = (ms: number): string => new Date(ms + OFFSET).toISOString().slice(0, 10);
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`) - OFFSET;

describe('Account-scoped report exports (one shop or one shipper)', () => {
  let admin: AdminApp;
  let system: SystemSession;
  let full: ActivatedAdmin;
  let shopA = '';
  let shopB = '';
  let driverA = '';
  let driverB = '';
  let day = '';
  let hash = '';
  const shopIds: string[] = [];
  const phones: string[] = [];
  const codes = { a: [] as string[], b: [] as string[] };
  const versions = new Map<string, number>();

  const grant = async (who: ActivatedAdmin, key: string): Promise<void> => {
    const version = versions.get(`${who.userId}:${key}`) ?? 0;
    expect((await changeGrant(admin, system, 'grant', who.userId, key, version)).status).toBe(200);
    versions.set(`${who.userId}:${key}`, version + 1);
  };
  const revoke = async (who: ActivatedAdmin, key: string): Promise<void> => {
    const version = versions.get(`${who.userId}:${key}`) ?? 0;
    expect((await changeGrant(admin, system, 'revoke', who.userId, key, version)).status).toBe(200);
    versions.set(`${who.userId}:${key}`, version + 1);
  };
  const create = (body: Record<string, unknown>, key: string = randomUUID()) => postAs(admin, full.login, '/reports/exports', body, key);
  const base = (extra: Record<string, unknown>) => ({ format: 'csv', range: 'custom', from: day, to: day, ...extra });
  const runAll = async (): Promise<void> => {
    const service = admin.running.app.get(AdminReportService, { strict: false });
    for (let i = 0; i < 50 && (await service.processNext()); i++) {
    }
  };
  const jobs = async (): Promise<number> => Number((await admin.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM app.report_export_jobs WHERE requested_by = $1::uuid', [full.userId])).rows[0]?.n);
  const rowsLine = (text: string): number => Number(/^Số dòng,(\d+)/m.exec(text)?.[1]);
  const finish = async (body: Record<string, unknown>): Promise<{ id: string; job: Json; text: string }> => {
    const created = await create(body);
    expect(created.status).toBe(200);
    const id = String(adminData(created).job_id);
    await runAll();
    const listed = adminData(await getAs(admin, full.login, '/reports/exports')) as Json;
    const job = (listed.items as Json[]).find((item) => item.job_id === id) as Json;
    const file = await getAs(admin, full.login, `/reports/exports/${id}/download`);
    return { id, job, text: file.status === 200 ? file.text : '' };
  };

  async function newUser(): Promise<string> {
    const phone = randomPhone();
    phones.push(phone.normalized);
    admin.track(phone.normalized);
    const userId = randomUUID();
    await admin.pool.query(`INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at) VALUES ($1::uuid, $2, $3, now(), 'PHONE_VERIFIED', 'ACTIVE', 1, now(), now())`, [userId, phone.normalized, hash]);
    return userId;
  }

  async function seedOrder(shopId: string, code: string, status: 'COMPLETED' | 'PREPARING', itemsVnd: number, withFee: number | null): Promise<void> {
    const orderId = randomUUID();
    const at = new Date(dayStart(day) + 3_600_000).toISOString();
    const done = status === 'COMPLETED';
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER USER');
      await client.query(
        `INSERT INTO app.orders (order_id, code, client_ref, customer_user_id, shop_id, status, shop_name, shop_phone, shop_address_text, recipient_name, recipient_phone,
           address_text, items_original_total_vnd, items_total_vnd, paid_vnd, confirmed_at, ended_at, end_actor, end_reason, version, created_at, updated_at)
         VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6, 'Fixture shop', '+84900000001', 'Fixture address', 'Khách', '+84912345678',
           '12 Phố Huế', $7::bigint, $7::bigint, 0, $8::timestamptz, $9::timestamptz, $10, NULL, 1, $8::timestamptz, now())`,
        [orderId, code, randomUUID(), system.account.userId, shopId, status, itemsVnd, at, done ? at : null, done ? 'SHOP' : null],
      );
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER USER');
      if (withFee !== null) {
        const wallet = await client.query<{ wallet_id: string }>(
          `INSERT INTO app.shop_wallets (wallet_id, shop_id, balance_vnd, arrears_vnd, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, 0, 0, 1, now(), now())
           ON CONFLICT (shop_id) DO UPDATE SET version = app.shop_wallets.version RETURNING wallet_id::text AS wallet_id`,
          [randomUUID(), shopId],
        );
        await client.query(`INSERT INTO app.shop_fee_accruals (accrual_id, wallet_id, shop_id, order_id, month_key, amount_vnd, created_at) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, date_trunc('month', $5::timestamptz)::date, $6::bigint, $5::timestamptz)`, [randomUUID(), wallet.rows[0]?.wallet_id, shopId, orderId, at, withFee]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function seedAssignment(driverId: string, shopId: string, code: string, feeVnd: number, status: 'ACTIVE' | 'COMPLETED' = 'COMPLETED'): Promise<string> {
    const at = new Date(dayStart(day) + 2 * 3_600_000).toISOString();
    const deliveryId = randomUUID();
    const assignmentId = randomUUID();
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.deliveries DISABLE TRIGGER USER');
      await client.query('ALTER TABLE app.delivery_assignments DISABLE TRIGGER USER');
      await client.query(
        `INSERT INTO app.deliveries (
           delivery_id, code, source, shop_id, requested_by, state, shop_name, shop_phone, pickup_address_text, pickup_lat, pickup_lng,
           recipient_name, recipient_phone, dropoff_address_text, dropoff_lat, dropoff_lng, goods_description, goods_value_vnd, paid_vnd, fee_mode, fee_payer, fee_vnd,
           search_started_at, search_expires_at, picked_up_at, ended_at, version, created_at, updated_at)
         VALUES ($1::uuid, $2, 'DIRECT', $3::uuid, $4::uuid, 'completed', 'Fixture shop', '+84900000001', 'Fixture address', 21.0, 105.8,
           'Khách', '+84912345678', '12 Phố Huế', 21.0, 105.82, 'Hộp quà', 0, 0, 'STANDARD', 'CUSTOMER', $5,
           $6::timestamptz, $6::timestamptz + interval '30 minutes', $6::timestamptz, $6::timestamptz, 1, $6::timestamptz, $6::timestamptz)`,
        [deliveryId, code, shopId, system.account.userId, feeVnd, at],
      );
      await client.query(
        `INSERT INTO app.delivery_assignments (assignment_id, delivery_id, driver_id, status, accepted_at, commission_vnd, commission_policy, ended_at, end_actor, version, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $5::text, $4::timestamptz, 1000, 'COMMISSION_V1', CASE WHEN $5::text = 'ACTIVE' THEN NULL ELSE $4::timestamptz END, CASE WHEN $5::text = 'ACTIVE' THEN NULL ELSE 'SHIPPER' END, 1, $4::timestamptz, $4::timestamptz)`,
        [assignmentId, deliveryId, driverId, at, status],
      );
      await client.query('ALTER TABLE app.deliveries ENABLE TRIGGER USER');
      await client.query('ALTER TABLE app.delivery_assignments ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return assignmentId;
  }

  async function completeWithCommission(driverId: string, assignmentId: string, bookedAtMs: number): Promise<void> {
    const at = new Date(bookedAtMs).toISOString();
    const tables = ['delivery_assignments', 'driver_wallets', 'wallet_holds', 'wallet_ledger_entries'];
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      for (const table of tables) await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      await client.query(`UPDATE app.delivery_assignments SET status = 'COMPLETED', ended_at = COALESCE(ended_at, accepted_at), end_actor = 'SHIPPER' WHERE assignment_id = $1::uuid`, [assignmentId]);
      const wallet = await client.query<{ wallet_id: string; seq: string; balance: string }>(
        `UPDATE app.driver_wallets w SET balance_vnd = balance_vnd - 1000 WHERE w.driver_id = $1::uuid
         RETURNING w.wallet_id::text AS wallet_id, (SELECT max(sequence_no) FROM app.wallet_ledger_entries WHERE wallet_id = w.wallet_id)::text AS seq, w.balance_vnd::text AS balance`,
        [driverId],
      );
      const row = wallet.rows[0] as { wallet_id: string; seq: string; balance: string };
      await client.query(`INSERT INTO app.wallet_holds (hold_id, wallet_id, purpose, amount_vnd, status, commission_assignment_id, created_at, updated_at, resolved_at) VALUES ($1::uuid, $2::uuid, 'COMMISSION', 1000, 'CAPTURED', $3::uuid, $4::timestamptz, $4::timestamptz, $4::timestamptz)`, [randomUUID(), row.wallet_id, assignmentId, at]);
      await client.query(
        `INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, commission_assignment_id, created_at)
         VALUES ($1::uuid, $2::uuid, $3::int + 1, 'COMMISSION_DEBIT', -1000, $4::bigint, $5::uuid, $6::timestamptz)`,
        [randomUUID(), row.wallet_id, row.seq, row.balance, assignmentId, at],
      );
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

  function afterLedgerRead(write: () => Promise<void>): { fired: () => boolean; restore: () => void } {
    const transactions = admin.running.app.get(TransactionManager, { strict: false });
    const run = transactions.withTransaction.bind(transactions);
    let fired = false;
    const spy = jest.spyOn(transactions, 'withTransaction').mockImplementation((work) =>
      run((context) =>
        work({
          isActive: true,
          query: async (text: string, values?: readonly unknown[]) => {
            const result = await context.query(text, values);
            if (!fired && text.includes('app.wallet_ledger_entries')) {
              fired = true;
              await write();
            }
            return result;
          },
        } as TransactionContext),
      ),
    );
    return { fired: () => fired, restore: () => spy.mockRestore() };
  }

  async function bulkLedger(driverId: string, count: number, offsetMs = 4 * 3_600_000): Promise<void> {
    const at = new Date(dayStart(day) + offsetMs).toISOString();
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.driver_wallets DISABLE TRIGGER USER');
      await client.query('ALTER TABLE app.wallet_ledger_entries DISABLE TRIGGER USER');
      const wallet = await client.query<{ wallet_id: string; seq: string; balance: string }>(
        `SELECT w.wallet_id::text AS wallet_id, COALESCE((SELECT max(sequence_no) FROM app.wallet_ledger_entries WHERE wallet_id = w.wallet_id), 0)::text AS seq, w.balance_vnd::text AS balance FROM app.driver_wallets w WHERE w.driver_id = $1::uuid`,
        [driverId],
      );
      const row = wallet.rows[0] as { wallet_id: string; seq: string; balance: string };
      await client.query(
        `INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at)
         SELECT gen_random_uuid(), $1::uuid, $2::int + g, 'ADJUSTMENT_CREDIT', 1, $3::bigint + g, $4::timestamptz FROM generate_series(1, $5::int) AS g`,
        [row.wallet_id, row.seq, row.balance, at, count],
      );
      await client.query('UPDATE app.driver_wallets SET balance_vnd = balance_vnd + $2::bigint WHERE wallet_id = $1::uuid', [row.wallet_id, count]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.driver_wallets ENABLE TRIGGER USER');
      await client.query('ALTER TABLE app.wallet_ledger_entries ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function seedWallet(driverId: string, amount: number): Promise<void> {
    const walletId = randomUUID();
    const at = new Date(dayStart(day) + 4 * 3_600_000).toISOString();
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.driver_wallets DISABLE TRIGGER USER');
      await client.query('ALTER TABLE app.wallet_ledger_entries DISABLE TRIGGER USER');
      await client.query(`INSERT INTO app.driver_wallets (wallet_id, driver_id, balance_vnd, held_vnd, version, created_at, updated_at) VALUES ($1::uuid, $2::uuid, $3::bigint, 0, 1, $4::timestamptz, $4::timestamptz)`, [walletId, driverId, amount, at]);
      await client.query(`INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at) VALUES ($1::uuid, $2::uuid, 1, 'ADJUSTMENT_CREDIT', $3::bigint, $3::bigint, $4::timestamptz)`, [randomUUID(), walletId, amount, at]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE app.driver_wallets ENABLE TRIGGER USER');
      await client.query('ALTER TABLE app.wallet_ledger_entries ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  beforeAll(async () => {
    admin = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(admin);
    hash = await new Argon2idPasswordHasher().hash(ADMIN_PASSWORD);
    full = await activatedAdmin(admin, system, [permission('DRIVER', { view: true, review: true }), permission('SHOP')], `Tài khoản báo cáo ${tag}`);
    for (const key of ['report.read', 'report.export', 'wallet.read']) {
      await grant(full, key);
    }
    shopA = await createActiveShopFor(admin.pool, await newUser());
    shopB = await createActiveShopFor(admin.pool, await newUser());
    shopIds.push(shopA, shopB);
    day = vietnamDay(Date.now() - (20 + (parseInt(tag, 16) % 60)) * DAY);
    codes.a = [`A${tag}1`, `A${tag}2`];
    codes.b = [`B${tag}1`];
    await seedOrder(shopA, codes.a[0] as string, 'COMPLETED', 120_000, 3_000);
    await seedOrder(shopA, codes.a[1] as string, 'PREPARING', 50_000, null);
    await seedOrder(shopB, codes.b[0] as string, 'COMPLETED', 77_000, 2_000);
    driverA = await createDriverFor(admin.pool, await newUser(), { status: 'ACTIVE' });
    driverB = await createDriverFor(admin.pool, await newUser(), { status: 'ACTIVE' });
    await seedAssignment(driverA, shopA, `DA${tag}`, 15_000);
    await seedAssignment(driverB, shopB, `DB${tag}`, 18_000);
    await seedWallet(driverA, 250_000);
    await seedWallet(driverB, 90_000);
  });

  async function purgeCommissions(): Promise<void> {
    const mine = 'SELECT a.assignment_id FROM app.delivery_assignments a JOIN app.deliveries d ON d.delivery_id = a.delivery_id WHERE d.shop_id = ANY($1::uuid[])';
    const tables = ['wallet_ledger_entries', 'wallet_holds'];
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      for (const table of tables) await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
      for (const table of tables) await client.query(`DELETE FROM app.${table} WHERE commission_assignment_id IN (${mine})`, [shopIds]);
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

  afterAll(async () => {
    try {
      await purgeCommissions();
      await purgeDeliveriesOfShops(admin.pool, shopIds);
      const client = await admin.pool.connect();
      try {
        await client.query('BEGIN');
        for (const table of ['orders', 'shop_fee_accruals', 'shop_wallets']) {
          await client.query(`ALTER TABLE app.${table} DISABLE TRIGGER USER`);
        }
        await client.query('DELETE FROM app.shop_fee_accruals WHERE shop_id = ANY($1::uuid[])', [shopIds]);
        await client.query('DELETE FROM app.shop_wallets WHERE shop_id = ANY($1::uuid[])', [shopIds]);
        await client.query('DELETE FROM app.orders WHERE shop_id = ANY($1::uuid[])', [shopIds]);
        for (const table of ['orders', 'shop_fee_accruals', 'shop_wallets']) {
          await client.query(`ALTER TABLE app.${table} ENABLE TRIGGER USER`);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      for (const phone of phones) {
        await purgePhone(admin.pool, phone);
      }
      await purgeExportJobs(admin.pool, [full.userId, system.account.userId]);
      await purgeGrants(admin.pool);
      await admin.pool.query('DELETE FROM app.shop_members WHERE shop_id = ANY($1::uuid[])', [shopIds]);
      await admin.pool.query('DELETE FROM app.shops WHERE shop_id = ANY($1::uuid[])', [shopIds]);
    } finally {
      await admin.close();
    }
  });

  it('a shop export holds that shop only: A never sees a row of B, B never a row of A, and the file name carries the account code', async () => {
    const a = await finish(base({ kind: 'shops', shop_id: shopA }));
    expect([a.job.state, a.job.error_code]).toEqual(['DONE', null]);
    expect(a.job.file_name).toContain(`-${shopA.slice(0, 8)}-`);
    expect(a.job.filter).toMatchObject({ shop_id: shopA });
    for (const code of codes.a) expect(a.text).toContain(code);
    expect(a.text).not.toContain(codes.b[0]);
    expect(a.text).not.toContain(shopB);
    expect(a.text).toContain('120000');
    expect(a.text).toContain('3000');
    const b = await finish(base({ kind: 'shops', shop_id: shopB }));
    expect(b.job.state).toBe('DONE');
    expect(b.text).toContain(codes.b[0]);
    for (const code of codes.a) expect(b.text).not.toContain(code);
    expect(b.text).not.toContain(shopA);
    expect(a.text).not.toMatch(/password|token|bank_account|account_number/i);
  });

  it('a shipper export holds that shipper only, with trips and wallet ledger of the period', async () => {
    const a = await finish(base({ kind: 'shippers', driver_id: driverA }));
    expect([a.job.state, a.job.error_code]).toEqual(['DONE', null]);
    expect(a.text).toContain(`DA${tag}`);
    expect(a.text).toContain('15000');
    expect(a.text).toContain('250000');
    expect(a.text).not.toContain('Fixture driver');
    expect(a.text).not.toContain(`DB${tag}`);
    expect(a.job.row_count).toBe(rowsLine(a.text));
    const audited = await admin.pool.query<{ rows: string }>(`SELECT metadata->>'rows' AS rows FROM app.audit_logs WHERE action = 'admin.report.export.download.v1' AND resource_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [a.id]);
    expect(Number(audited.rows[0]?.rows)).toBe(rowsLine(a.text));
    expect(a.text).not.toContain('90000');
    const b = await finish(base({ kind: 'shippers', driver_id: driverB }));
    expect(b.text).toContain(`DB${tag}`);
    expect(b.text).not.toContain(`DA${tag}`);
    expect(b.text).not.toContain('250000');
  });

  it('without a filter the aggregate report is unchanged: no account line, no account in the filter, no extra table', async () => {
    const all = await finish(base({ kind: 'shops' }));
    expect(all.job.state).toBe('DONE');
    expect(all.job.filter).not.toHaveProperty('shop_id');
    expect(all.job.file_name).toMatch(/^11ship-shops-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\.csv$/);
    expect(all.text).not.toContain('Tài khoản');
    expect(all.text).not.toContain('Đối soát công nợ');
    expect(all.text).toContain('Báo cáo theo quán');
  });

  it('bad ids are refused before any job exists: empty, malformed, nil, null, both ids, wrong kind, and ids that do not exist', async () => {
    const before = await jobs();
    const nil = '00000000-0000-0000-0000-000000000000';
    const bad: Array<Record<string, unknown>> = [
      { kind: 'shops', shop_id: '' },
      { kind: 'shops', shop_id: 'not-a-uuid' },
      { kind: 'shops', shop_id: nil },
      { kind: 'shops', shop_id: null },
      { kind: 'shops', shop_id: shopA.toUpperCase().slice(0, 35) },
      { kind: 'shops', shop_id: shopA, driver_id: driverA },
      { kind: 'shippers', shop_id: shopA },
      { kind: 'shops', driver_id: driverA },
      { kind: 'deliveries', shop_id: shopA },
      { kind: 'money', driver_id: driverA },
      { kind: 'shops', shop_id: [shopA] },
    ];
    for (const body of bad) {
      const response = await create(base(body));
      expect([JSON.stringify(body), response.status, adminErrorCode(response)]).toEqual([JSON.stringify(body), 400, 'ADMIN_INPUT_INVALID']);
    }
    const noShop = await create(base({ kind: 'shops', shop_id: randomUUID() }));
    expect([noShop.status, adminErrorCode(noShop)]).toEqual([404, 'SHOP_NOT_FOUND']);
    const noDriver = await create(base({ kind: 'shippers', driver_id: randomUUID() }));
    expect([noDriver.status, adminErrorCode(noDriver)]).toEqual([404, 'DRIVER_NOT_FOUND']);
    expect(await jobs()).toBe(before);
  });

  it('a very large period is refused and creates no job', async () => {
    const before = await jobs();
    const wide = await create({ kind: 'shops', format: 'csv', range: 'custom', from: '2020-01-01', to: vietnamDay(Date.now()), shop_id: shopA });
    expect(wide.status).toBeGreaterThanOrEqual(400);
    expect(await jobs()).toBe(before);
  });

  it('the same key is the same job; the same key with another account is a conflict; parallel requests with different keys make separate complete jobs and with the same key one job', async () => {
    const before = await jobs();
    const key = randomUUID();
    const first = await create(base({ kind: 'shops', shop_id: shopA }), key);
    const again = await create(base({ kind: 'shops', shop_id: shopA }), key);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(String(adminData(again).job_id)).toBe(String(adminData(first).job_id));
    const other = await create(base({ kind: 'shops', shop_id: shopB }), key);
    expect([other.status, adminErrorCode(other)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    const shipperKey = randomUUID();
    expect((await create(base({ kind: 'shippers', driver_id: driverA }), shipperKey)).status).toBe(200);
    const otherShipper = await create(base({ kind: 'shippers', driver_id: driverB }), shipperKey);
    expect([otherShipper.status, adminErrorCode(otherShipper)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    const aggregateKey = randomUUID();
    expect((await create(base({ kind: 'shops' }), aggregateKey)).status).toBe(200);
    const narrowed = await create(base({ kind: 'shops', shop_id: shopA }), aggregateKey);
    expect([narrowed.status, adminErrorCode(narrowed)]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await jobs()).toBe(before + 3);
    await runAll();

    const parallel = await Promise.all([create(base({ kind: 'shops', shop_id: shopA })), create(base({ kind: 'shops', shop_id: shopB })), create(base({ kind: 'shops', shop_id: shopA }), key)]);
    expect(parallel.map((r) => r.status)).toEqual([200, 200, 200]);
    const ids = parallel.map((r) => String(adminData(r).job_id));
    expect(new Set(ids).size).toBe(3);
    expect(ids[2]).toBe(String(adminData(first).job_id));
    const sameKey = randomUUID();
    const twins = await Promise.all([create(base({ kind: 'shops', shop_id: shopA }), sameKey), create(base({ kind: 'shops', shop_id: shopA }), sameKey)]);
    const twinIds = twins.map((r) => String(adminData(r).job_id));
    expect(twins.map((r) => r.status)).toEqual([200, 200]);
    expect(twinIds[0]).toBe(twinIds[1]);
    expect((await admin.pool.query('SELECT 1 FROM app.report_export_jobs WHERE job_id = $1::uuid', [twinIds[0]])).rowCount).toBe(1);
    await runAll();
    for (const id of [...ids, ...twinIds]) {
      const state = await admin.pool.query<{ state: string }>('SELECT state FROM app.report_export_jobs WHERE job_id = $1::uuid', [id]);
      expect(state.rows[0]?.state).toBe('DONE');
    }
  });

  it('a run that cannot finish leaves a FAILED job and no file: too many rows, a vanished account, a revoked right', async () => {
    const client = await admin.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER USER');
      await client.query(
        `INSERT INTO app.orders (order_id, code, client_ref, customer_user_id, shop_id, status, shop_name, shop_phone, shop_address_text, recipient_name, recipient_phone,
           address_text, items_original_total_vnd, items_total_vnd, paid_vnd, confirmed_at, ended_at, end_actor, end_reason, version, created_at, updated_at)
         SELECT gen_random_uuid(), 'X' || $2 || g, gen_random_uuid(), $3::uuid, $1::uuid, 'PREPARING', 'Fixture shop', '+84900000001', 'Fixture address', 'Khách', '+84912345678',
           '12 Phố Huế', 1000, 1000, 0, $4::timestamptz, NULL, NULL, NULL, 1, $4::timestamptz, now()
         FROM generate_series(1, 20001) AS g`,
        [shopB, tag, system.account.userId, new Date(dayStart(day) + 5 * 3_600_000).toISOString()],
      );
      await client.query('ALTER TABLE app.orders ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const big = await finish(base({ kind: 'shops', shop_id: shopB }));
    expect([big.job.state, big.job.error_code, big.job.file_name, big.text]).toEqual(['FAILED', 'TOO_MANY_ROWS', null, '']);
    expect((await admin.pool.query('SELECT 1 FROM app.report_export_files WHERE job_id = $1::uuid', [big.id])).rowCount).toBe(0);

    const created = await create(base({ kind: 'shippers', driver_id: driverA }));
    const id = String(adminData(created).job_id);
    await admin.pool.query(`UPDATE app.report_export_jobs SET filter = jsonb_set(filter, '{driver_id}', to_jsonb($2::text)) WHERE job_id = $1::uuid`, [id, randomUUID()]);
    await runAll();
    const gone = await admin.pool.query<{ state: string; error_code: string | null; file_name: string | null }>('SELECT state, error_code, file_name FROM app.report_export_jobs WHERE job_id = $1::uuid', [id]);
    expect(gone.rows[0]).toEqual({ state: 'FAILED', error_code: 'ACCOUNT_NOT_FOUND', file_name: null });
    expect((await admin.pool.query('SELECT 1 FROM app.report_export_files WHERE job_id = $1::uuid', [id])).rowCount).toBe(0);

    const stuck = await create(base({ kind: 'shops', shop_id: shopA }));
    const stuckId = String(adminData(stuck).job_id);
    await admin.pool.query(`UPDATE app.report_export_jobs SET state = 'RUNNING', started_at = now() - interval '1 hour' WHERE job_id = $1::uuid`, [stuckId]);
    await runAll();
    const interrupted = await admin.pool.query<{ state: string; error_code: string | null }>('SELECT state, error_code FROM app.report_export_jobs WHERE job_id = $1::uuid', [stuckId]);
    expect(interrupted.rows[0]).toEqual({ state: 'FAILED', error_code: 'INTERRUPTED' });
    expect((await admin.pool.query('SELECT 1 FROM app.report_export_files WHERE job_id = $1::uuid', [stuckId])).rowCount).toBe(0);
  });

  it('shipper account export needs wallet.read at create, replay, run and download; the aggregate shipper report does not', async () => {
    const limited = await activatedAdmin(admin, system, [permission('DRIVER'), permission('SHOP')], `Xuất không ví ${tag}`);
    await grant(limited, 'report.read');
    await grant(limited, 'report.export');
    const as = (body: Record<string, unknown>, key: string = randomUUID()) => postAs(admin, limited.login, '/reports/exports', body, key);
    const fetchJob = async (id: string): Promise<Json> => ((adminData(await getAs(admin, limited.login, '/reports/exports')) as Json).items as Json[]).find((item) => item.job_id === id) as Json;
    try {
      const refused = await as(base({ kind: 'shippers', driver_id: driverA }));
      expect([refused.status, adminErrorCode(refused)]).toEqual([403, 'ADMIN_FORBIDDEN']);
      expect((await as(base({ kind: 'shippers' }))).status).toBe(200);
      expect((await as(base({ kind: 'shops', shop_id: shopA }))).status).toBe(200);
      await purgeExportJobs(admin.pool, [limited.userId]);

      await grant(limited, 'wallet.read');
      const key = randomUUID();
      const made = await as(base({ kind: 'shippers', driver_id: driverA }), key);
      expect(made.status).toBe(200);
      const madeId = String(adminData(made).job_id);
      await revoke(limited, 'wallet.read');
      const replay = await as(base({ kind: 'shippers', driver_id: driverA }), key);
      expect([replay.status, adminErrorCode(replay)]).toEqual([403, 'ADMIN_FORBIDDEN']);
      await runAll();
      const run = await fetchJob(madeId);
      expect([run.state, run.error_code, run.file_name]).toEqual(['FAILED', 'PERMISSION_REVOKED', null]);
      expect((await admin.pool.query('SELECT 1 FROM app.report_export_files WHERE job_id = $1::uuid', [madeId])).rowCount).toBe(0);

      await grant(limited, 'wallet.read');
      const second = await as(base({ kind: 'shippers', driver_id: driverA }));
      const secondId = String(adminData(second).job_id);
      await runAll();
      expect((await fetchJob(secondId)).state).toBe('DONE');
      expect((await getAs(admin, limited.login, `/reports/exports/${secondId}/download`)).status).toBe(200);
      await revoke(limited, 'wallet.read');
      const blocked = await getAs(admin, limited.login, `/reports/exports/${secondId}/download`);
      expect([blocked.status, adminErrorCode(blocked)]).toEqual([403, 'ADMIN_FORBIDDEN']);
    } finally {
      await purgeExportJobs(admin.pool, [limited.userId]);
    }
  });

  it('the row cap counts both tables together: 20000 rows pass, 20001 fail with no file, while each table stays under the cap', async () => {
    const userId = await newUser();
    const driverC = await createDriverFor(admin.pool, userId, { status: 'ACTIVE' });
    await seedAssignment(driverC, shopA, `DC${tag}`, 9_000);
    await seedAssignment(driverC, shopA, `DD${tag}`, 9_000);
    await seedWallet(driverC, 1);
    await bulkLedger(driverC, 19_997);
    const exact = await finish(base({ kind: 'shippers', driver_id: driverC }));
    expect([exact.job.state, exact.job.error_code, exact.job.row_count]).toEqual(['DONE', null, 20_000]);
    expect(rowsLine(exact.text)).toBe(20_000);
    await bulkLedger(driverC, 1, 5 * 3_600_000);
    const over = await finish(base({ kind: 'shippers', driver_id: driverC }));
    expect([over.job.state, over.job.error_code, over.job.file_name, over.text]).toEqual(['FAILED', 'TOO_MANY_ROWS', null, '']);
    expect((await admin.pool.query('SELECT 1 FROM app.report_export_files WHERE job_id = $1::uuid', [over.id])).rowCount).toBe(0);
  });

  it('totals come from the rows that were read: a write that commits between the reads changes neither the summary nor the row count', async () => {
    const accounts = admin.running.app.get(AccountReportReader, { strict: false });
    const shopRead = accounts.shopOrders.bind(accounts);
    const shopSpy = jest.spyOn(accounts, 'shopOrders').mockImplementation(async (...args) => {
      const rows = await shopRead(...args);
      await seedOrder(shopA, `W${tag}`, 'COMPLETED', 1_000_000, null);
      return rows;
    });
    try {
      const shop = await finish(base({ kind: 'shops', shop_id: shopA }));
      expect([shop.job.state, shop.job.error_code]).toEqual(['DONE', null]);
      expect(shop.text).not.toContain(`W${tag}`);
      expect(shop.text).toMatch(/Số đơn trong kỳ,2\b/);
      expect(shop.text).not.toContain('1000000');
    } finally {
      shopSpy.mockRestore();
    }
    const hook = afterLedgerRead(() => bulkLedger(driverB, 1, 6 * 3_600_000));
    try {
      const shipper = await finish(base({ kind: 'shippers', driver_id: driverB }));
      expect(shipper.job.state).toBe('DONE');
      expect(shipper.text).toMatch(/Điều chỉnh \(ròng\),90000\b/);
      expect(rowsLine(shipper.text)).toBe(shipper.job.row_count);
      expect(hook.fired()).toBe(true);
    } finally {
      hook.restore();
    }
  });

  it('a trip completed with its commission right after the ledger was read cannot split the file; trips go by acceptance date, the ledger by booking date', async () => {
    const driverD = await createDriverFor(admin.pool, await newUser(), { status: 'ACTIVE' });
    await seedWallet(driverD, 50_000);
    const later = await seedAssignment(driverD, shopA, `DL${tag}`, 7_000);
    await completeWithCommission(driverD, later, dayStart(day) + 3 * DAY);
    const racing = await seedAssignment(driverD, shopA, `DR${tag}`, 8_000, 'ACTIVE');
    const line = (text: string, code: string): string[] => (text.split(/\r?\n/).find((row) => row.startsWith(`${code},`)) ?? '').split(',').slice(3);
    const debits = (text: string): number => text.split(/\r?\n/).filter((row) => row.includes(',Phí nền tảng,-1000,')).length;

    const hook = afterLedgerRead(() => completeWithCommission(driverD, racing, dayStart(day) + 6 * 3_600_000));
    try {
      const during = await finish(base({ kind: 'shippers', driver_id: driverD }));
      expect([during.job.state, during.job.error_code, hook.fired()]).toEqual(['DONE', null, true]);
      expect(line(during.text, `DR${tag}`)).toEqual(['ACTIVE', '8000', '']);
      expect(line(during.text, `DL${tag}`)).toEqual(['COMPLETED', '7000', '1000']);
      expect(debits(during.text)).toBe(0);
      expect(during.text).toMatch(/Phí nền tảng đã thu \(sổ cái trong kỳ\),0\b/);
    } finally {
      hook.restore();
    }

    const after = await finish(base({ kind: 'shippers', driver_id: driverD }));
    expect(line(after.text, `DR${tag}`)).toEqual(['COMPLETED', '8000', '1000']);
    expect(debits(after.text)).toBe(1);
    expect(after.text).toMatch(/Phí nền tảng đã thu \(sổ cái trong kỳ\),1000\b/);
  });
});
