import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Pool } from 'pg';
import { TopupInvoiceBuyers } from '../../apps/backend/src/finance/invoice-buyer/topup-invoice-buyers';
import { AccountDeletionSweeper } from '../../apps/backend/src/accounts/account-deletion/account-deletion-sweeper';
import { ApiResponse, AuthApp, countRows, dataOf, errorCode, obtainProof, PASSWORD, Phone, randomPhone, startAuthApp } from './support/auth-fixtures';
import { REPO_ROOT } from './support/test-helpers';

const TERMS = 'terms-20261114-v3';
const PRIVACY = 'privacy-20261114-v3';
const WEB_SHIP = { device_id: 'web-ship-0001', platform: 'WEB', app: 'SHIP' };
const WEB_FOOD = { device_id: 'web-food-0001', platform: 'WEB', app: 'FOOD' };
const tag = randomBytes(3).toString('hex').toUpperCase();
const BASE = '/driver/wallet';
const KEY = 'einvoice_enabled';
const MIGRATION = '1801526400000_topup-invoice-buyers.sql';

const PERSONAL = { type: 'personal', name: 'Nguyễn Văn Hóa Đơn', national_id: '012345678901', address: '1 Lê Lợi, Quận 1' };
const COMPANY = { type: 'company', name: 'Công ty ABC', tax_code: '0101234567-001', address: '2 Hai Bà Trưng', email: 'ketoan@example.test' };

interface Shipper {
  readonly phone: Phone;
  readonly userId: string;
  readonly token: string;
  readonly driverId: string;
}

describe('E-invoice buyer information on a Shipper top-up request', () => {
  let app: AuthApp;
  let pool: Pool;
  let accountId: string;
  let adminUserId: string;

  beforeAll(async () => {
    app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } } });
    pool = app.pool;
    accountId = randomUUID();
    await pool.query(
      `INSERT INTO app.system_owned_bank_accounts (system_account_id, bank_id, account_number, account_holder, can_receive, created_at, updated_at)
       VALUES ($1::uuid, 'VCB', $2, 'CONG TY TEST 11SHIP', true, now(), now())`,
      [accountId, String(Math.floor(1e9 + Math.random() * 9e9))],
    );
    adminUserId = (await newShipper({ driver: false })).userId;
  });

  afterAll(async () => {
    try {
      await pool.query(`DELETE FROM app.system_settings WHERE setting_key = $1`, [KEY]);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE app.system_owned_bank_accounts DISABLE TRIGGER wallet_system_accounts_no_delete');
        await client.query('DELETE FROM app.system_owned_bank_accounts WHERE system_account_id = $1::uuid', [accountId]);
        await client.query('ALTER TABLE app.system_owned_bank_accounts ENABLE TRIGGER wallet_system_accounts_no_delete');
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } finally {
      await app.close();
    }
  });

  async function loginAs(phone: Phone, device: Record<string, string>): Promise<string> {
    const response = await app.call('POST', '/client-auth/login', { headers: { 'idempotency-key': randomUUID() }, body: { phone: phone.local, password: PASSWORD, device } });
    expect(response.status).toBe(200);
    return String(dataOf(response).access_token);
  }

  async function newShipper(options: { driver?: boolean } = {}): Promise<Shipper> {
    const phone = randomPhone();
    const proof = await obtainProof(app, phone);
    const name = `Nguyễn Văn Nạp ${tag}`;
    const registered = await app.call('POST', '/client-auth/register', {
      headers: { 'idempotency-key': randomUUID() },
      body: { phone: phone.local, password: PASSWORD, verification_token: proof.proofToken, device: { ...WEB_FOOD }, full_name: name, consent: { terms_version: TERMS, privacy_version: PRIVACY } },
    });
    expect(registered.status).toBe(201);
    const userId = String(dataOf(registered).user_id);
    let token = await loginAs(phone, WEB_SHIP);
    let driverId = '';
    if (options.driver !== false) {
      const created = await app.call('POST', '/onboarding/driver', { bearer: token, headers: { 'idempotency-key': randomUUID() }, body: { full_name: name, plate_number: '59X1-123.45' } });
      expect(created.status).toBe(201);
      driverId = String(dataOf(created).driver_id);
      token = await loginAs(phone, WEB_SHIP);
    }
    return { phone, userId, token, driverId };
  }

  const setSwitch = (value: boolean): Promise<unknown> =>
    pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at) VALUES ($1, $2, 1, $3::uuid, now() - interval '1 hour')
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1`,
      [KEY, value, adminUserId],
    );
  const create = (token: string, body: unknown, key: string = randomUUID()): Promise<ApiResponse> =>
    app.call('POST', `${BASE}/topup-requests`, { bearer: token, headers: { 'idempotency-key': key }, body });
  const summary = async (token: string): Promise<Record<string, unknown>> => dataOf(await app.call('GET', BASE, { bearer: token }));
  const requestRows = (driverId: string): Promise<number> => countRows(pool, 'SELECT 1 FROM app.wallet_topup_requests WHERE driver_id = $1::uuid', [driverId]);
  const buyerRows = (userId: string): Promise<number> => countRows(pool, 'SELECT 1 FROM app.topup_invoice_buyers WHERE user_id = $1::uuid', [userId]);

  it('keeps the old request exactly as before: no field, no buyer row, and the wallet answers with the prompt state', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const key = randomUUID();
    const first = await create(s.token, { amount_vnd: 100_000 }, key);
    expect(first.status).toBe(201);
    expect(Object.keys(dataOf(first))).not.toContain('invoice_buyer');
    expect(dataOf(await create(s.token, { amount_vnd: 100_000 }, key)).request_id).toBe(dataOf(first).request_id);
    expect(await requestRows(s.driverId)).toBe(1);
    expect(await buyerRows(s.userId)).toBe(0);
    expect(await summary(s.token)).toMatchObject({ invoice_prompt_enabled: true, last_invoice_buyer: null });
  });

  it('stores a personal buyer with the request and offers it back; a null buyer means no buyer', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const response = await create(s.token, { amount_vnd: 100_000, invoice_buyer: { ...PERSONAL, name: `  ${PERSONAL.name}  ` } });
    expect(response.status).toBe(201);
    expect(await buyerRows(s.userId)).toBe(1);
    expect(await pool.query('SELECT request_id::text, owner_kind, owner_id::text FROM app.topup_invoice_buyers WHERE user_id = $1::uuid', [s.userId])).toMatchObject({
      rows: [{ request_id: dataOf(response).request_id, owner_kind: 'DRIVER', owner_id: s.driverId }],
    });
    expect(await summary(s.token)).toMatchObject({ invoice_prompt_enabled: true, last_invoice_buyer: PERSONAL });
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: null })).status).toBe(201);
    expect(await buyerRows(s.userId)).toBe(1);
  });

  it('stores a company buyer and the latest one wins', async () => {
    await setSwitch(true);
    const s = await newShipper();
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL })).status).toBe(201);
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: COMPANY })).status).toBe(201);
    expect((await summary(s.token)).last_invoice_buyer).toEqual(COMPANY);
  });

  it.each<[string, unknown, string]>([
    ['an empty name', { ...PERSONAL, name: '   ' }, 'invoice_buyer.name'],
    ['a name over the limit', { ...PERSONAL, name: 'a'.repeat(101) }, 'invoice_buyer.name'],
    ['a control character', { ...PERSONAL, address: 'x\u0007y' }, 'invoice_buyer.address'],
    ['a short national id', { ...PERSONAL, national_id: '1234' }, 'invoice_buyer.national_id'],
    ['a bad tax code', { ...COMPANY, tax_code: '123' }, 'invoice_buyer.tax_code'],
    ['a malformed email', { ...COMPANY, email: 'nope' }, 'invoice_buyer.email'],
    ['an unknown field', { ...PERSONAL, phone: '0900000000' }, 'invoice_buyer'],
    ['a wrong kind', 'text', 'invoice_buyer'],
    ['a wrong type', { ...PERSONAL, type: 'x' }, 'invoice_buyer.type'],
  ])('refuses %s, names the field, repeats no value and creates nothing', async (_name, buyer, field) => {
    await setSwitch(true);
    const s = await newShipper();
    const response = await create(s.token, { amount_vnd: 100_000, invoice_buyer: buyer });
    expect(response.status).toBe(400);
    expect(errorCode(response)).toBe('INVOICE_BUYER_INVALID');
    expect(response.body.error?.details).toEqual({ field });
    expect(response.text).not.toMatch(/Nguyễn|012345678901|aaaa|0900000000|nope/);
    expect(await requestRows(s.driverId)).toBe(0);
    expect(await buyerRows(s.userId)).toBe(0);
  });

  it('a replay of the same key and buyer creates nothing more; the same key with another buyer is refused', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const key = randomUUID();
    const first = await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }, key);
    expect(first.status).toBe(201);
    expect(dataOf(await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }, key)).request_id).toBe(dataOf(first).request_id);
    const other = await create(s.token, { amount_vnd: 100_000, invoice_buyer: COMPANY }, key);
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(errorCode(other)).toBe('IDEMPOTENCY_KEY_REUSED');
    const none = await create(s.token, { amount_vnd: 100_000 }, key);
    expect(errorCode(none)).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await requestRows(s.driverId)).toBe(1);
    expect(await buyerRows(s.userId)).toBe(1);
  });

  it('keeps the buyer fingerprint, never the identifier, in the idempotency record', async () => {
    await setSwitch(true);
    const s = await newShipper();
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL })).status).toBe(201);
    const stored = await pool.query(`SELECT row_to_json(r)::text AS j FROM app.idempotency_records r WHERE r::text LIKE '%' || $1 || '%'`, [s.userId]);
    expect(stored.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored.rows)).not.toContain(PERSONAL.national_id);
    expect(JSON.stringify(stored.rows)).not.toContain('Hóa Đơn');
  });

  it('two requests at once with the same key create one request and one buyer row', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const key = randomUUID();
    const results = await Promise.all([create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }, key), create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }, key)]);
    expect(results.some((r) => r.status === 201)).toBe(true);
    expect(await requestRows(s.driverId)).toBe(1);
    expect(await buyerRows(s.userId)).toBe(1);
  });

  it('two requests at once with different keys keep each buyer with its own request', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const [a, b] = await Promise.all([create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }), create(s.token, { amount_vnd: 120_000, invoice_buyer: COMPANY })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const rows = await pool.query<{ request_id: string; buyer_type: string }>('SELECT request_id::text, buyer_type FROM app.topup_invoice_buyers WHERE user_id = $1::uuid', [s.userId]);
    const byId = new Map(rows.rows.map((row) => [row.request_id, row.buyer_type]));
    expect(byId.get(String(dataOf(a).request_id))).toBe('personal');
    expect(byId.get(String(dataOf(b).request_id))).toBe('company');
  });

  it('with the switch off the request is created, the buyer is ignored and nothing is stored or offered', async () => {
    await setSwitch(false);
    const s = await newShipper();
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL })).status).toBe(201);
    expect(await requestRows(s.driverId)).toBe(1);
    expect(await buyerRows(s.userId)).toBe(0);
    expect(await summary(s.token)).toMatchObject({ invoice_prompt_enabled: false, last_invoice_buyer: null });
    await setSwitch(true);
    expect((await summary(s.token)).last_invoice_buyer).toBeNull();
  });

  it('with no switch row at all the prompt is off and a buyer is not stored', async () => {
    await pool.query('DELETE FROM app.system_settings WHERE setting_key = $1', [KEY]);
    const s = await newShipper();
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL })).status).toBe(201);
    expect(await buyerRows(s.userId)).toBe(0);
    expect(await summary(s.token)).toMatchObject({ invoice_prompt_enabled: false, last_invoice_buyer: null });
  });

  it('a failure while storing the buyer rolls the whole request back: no orphan request, and the key stays usable', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const spy = jest.spyOn(TopupInvoiceBuyers.prototype, 'record').mockRejectedValueOnce(new Error('storage failed'));
    const key = randomUUID();
    try {
      expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }, key)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await requestRows(s.driverId)).toBe(0);
    expect(await buyerRows(s.userId)).toBe(0);
    expect((await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL }, key)).status).toBe(201);
    expect(await requestRows(s.driverId)).toBe(1);
    expect(await buyerRows(s.userId)).toBe(1);
  });

  it('another Shipper never sees the buyer of someone else', async () => {
    await setSwitch(true);
    const a = await newShipper();
    const b = await newShipper();
    expect((await create(a.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL })).status).toBe(201);
    expect((await summary(b.token)).last_invoice_buyer).toBeNull();
    expect((await summary(a.token)).last_invoice_buyer).toEqual(PERSONAL);
  });

  it('erasing the account removes the stored buyer', async () => {
    await setSwitch(true);
    const s = await newShipper();
    const made = await create(s.token, { amount_vnd: 100_000, invoice_buyer: PERSONAL });
    expect(made.status).toBe(201);
    const cancelled = await app.call('POST', `${BASE}/topup-requests/${String(dataOf(made).request_id)}/cancel`, { bearer: s.token, headers: { 'idempotency-key': randomUUID() }, body: { expected_version: 1 } });
    expect(cancelled.status).toBe(200);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.phone_verifications DISABLE TRIGGER USER');
      await client.query("UPDATE app.phone_verifications SET created_at = created_at - interval '1 hour', expires_at = expires_at - interval '1 hour' WHERE phone_normalized = $1", [s.phone.normalized]);
      await client.query('ALTER TABLE app.phone_verifications ENABLE TRIGGER USER');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    const precheck = await app.call('GET', '/account/deletion/precheck', { bearer: s.token });
    const consent = { accept_forfeit: true, forfeit_vnd: String(precheck.body.data?.forfeit_vnd ?? '0') };
    const code = await app.call('POST', '/account/deletion/code', { bearer: s.token, body: consent });
    expect(code.status).toBe(200);
    const verificationId = String(code.body.data?.verification_id);
    const done = await app.call('POST', '/account/deletion/confirm', { bearer: s.token, body: { verification_id: verificationId, otp: app.provider.lastOtpFor(s.phone.normalized), ...consent } });
    expect(done.status).toBe(200);
    expect(await buyerRows(s.userId)).toBe(1);
    await app.running.app.get(AccountDeletionSweeper).sweep();
    expect(await buyerRows(s.userId)).toBe(0);
  });

  describe('migration', () => {
    const sql = readFileSync(join(REPO_ROOT, 'database', 'migrations', MIGRATION), 'utf8');
    const down = sql.split('-- Down Migration')[1] as string;

    async function inRollback<T>(work: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        return await work(client);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    }

    const insertBuyer = (userId: string, overrides: Record<string, unknown> = {}) => {
      const row = { owner_kind: 'DRIVER', buyer_type: 'personal', national_id: '012345678901', tax_code: null, name: 'A', address: 'B', email: null, ...overrides };
      return [
        `INSERT INTO app.topup_invoice_buyers (owner_kind, request_id, owner_id, user_id, buyer_type, name, national_id, tax_code, address, email)
         VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10)`,
        [row.owner_kind, randomUUID(), randomUUID(), userId, row.buyer_type, row.name, row.national_id, row.tax_code, row.address, row.email] as unknown[],
      ] as [string, unknown[]];
    };

    it('rejects rows that break the format rules of the table', async () => {
      const user = await newShipper({ driver: false });
      for (const bad of [{ national_id: '1234' }, { national_id: null }, { buyer_type: 'company', national_id: null, tax_code: null }, { buyer_type: 'company', national_id: null, tax_code: '123' }, { buyer_type: 'company', national_id: '012345678901', tax_code: '0101234567' }, { name: '  ' }, { owner_kind: 'OTHER' }]) {
        await inRollback(async (client) => {
          await expect(client.query(...insertBuyer(user.userId, bad))).rejects.toThrow();
        });
      }
    });

    it('Down refuses while buyer rows exist, and while a job has no buyer name', async () => {
      const user = await newShipper({ driver: false });
      await inRollback(async (client) => {
        await client.query(...insertBuyer(user.userId));
        await expect(client.query(down)).rejects.toThrow('TOPUP_INVOICE_BUYERS_NOT_EMPTY');
      });
      await inRollback(async (client) => {
        await client.query('DELETE FROM app.topup_invoice_buyers');
        await client.query(`INSERT INTO app.einvoice_jobs (environment, provider_account_id, source_kind, topup_id, amount_vnd, paid_at) VALUES ('SANDBOX', 'p', 'SHOP_TOPUP', $1::uuid, 100000, now())`, [randomUUID()]);
        await expect(client.query(down)).rejects.toThrow('EINVOICE_JOBS_WITHOUT_BUYER');
      });
    });

    it('Down succeeds on an empty table and puts the old constraints back', async () => {
      await inRollback(async (client) => {
        await client.query(`DELETE FROM app.einvoice_jobs WHERE buyer_name IS NULL OR buyer_phone IS NULL`);
        await client.query(`DELETE FROM app.topup_invoice_buyers`);
        await client.query(down);
        expect((await client.query(`SELECT to_regclass('app.topup_invoice_buyers') AS t`)).rows[0].t).toBeNull();
        await expect(client.query(`INSERT INTO app.einvoice_jobs (environment, provider_account_id, source_kind, topup_id, amount_vnd, paid_at) VALUES ('SANDBOX', 'p', 'SHOP_TOPUP', $1::uuid, 100000, now())`, [randomUUID()])).rejects.toThrow();
      });
    });
  });
});
