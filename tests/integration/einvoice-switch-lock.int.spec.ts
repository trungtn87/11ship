import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { Pool } from 'pg';
import { SystemSettingsReader } from '../../apps/backend/src/admin/system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../../apps/backend/src/admin/system-settings/system-settings-repository';
import { EinvoiceAccountSource } from '../../apps/backend/src/integrations/einvoice/einvoice-account';
import { EinvoiceClient } from '../../apps/backend/src/integrations/einvoice/einvoice-client';
import { EinvoiceConfig, readEinvoiceConfig } from '../../apps/backend/src/integrations/einvoice/einvoice-config';
import { EinvoiceJob, EinvoiceRepository } from '../../apps/backend/src/integrations/einvoice/einvoice-repository';
import { EinvoiceService } from '../../apps/backend/src/integrations/einvoice/einvoice.service';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { randomPhone } from './support/auth-fixtures';
import { accountParts, buyerSource } from './support/einvoice-fixtures';
import { loadIntegrationConfig } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

const ENV = { EINVOICE_CLIENT_ID: 'i', EINVOICE_CLIENT_SECRET: 's', EINVOICE_PROVIDER_ACCOUNT_ID: 'p' } as NodeJS.ProcessEnv;
const KEY = 'einvoice_enabled';

class PausingRepository extends EinvoiceRepository {
  reached: Promise<void>;
  release: () => void = () => undefined;
  #signal: () => void = () => undefined;
  #open: Promise<void>;

  constructor() {
    super();
    this.reached = new Promise((resolve) => (this.#signal = resolve));
    this.#open = new Promise((resolve) => (this.release = resolve));
  }

  override async markSending(...args: Parameters<EinvoiceRepository['markSending']>): Promise<boolean> {
    const marked = await super.markSending(...args);
    this.#signal();
    await this.#open;
    return marked;
  }
}

describe('the e-invoice switch is read under a shared row lock (real PostgreSQL, independent connections)', () => {
  let pool: Pool;
  let userId: string;
  const transactions = () => managerFor(poolClientSource(pool));
  const config = (): EinvoiceConfig => {
    const result = readEinvoiceConfig(ENV);
    if (result.kind !== 'READY') throw new Error('expected READY');
    return result.config;
  };

  beforeAll(async () => {
    pool = testPool(loadIntegrationConfig().database, { poolMax: 6 });
    userId = randomUUID();
    await pool.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, '$argon2id$unit', NULL, 'ADMIN_PROVISIONED', 'ACTIVE', 1, now(), now())`,
      [userId, randomPhone().normalized],
    );
  });
  afterEach(async () => {
    await pool.query('DELETE FROM app.einvoice_jobs');
    await pool.query('DELETE FROM app.system_settings WHERE setting_key = $1', [KEY]);
  });
  afterAll(async () => {
    await pool.query('DELETE FROM app.users WHERE user_id = $1::uuid', [userId]);
    await pool.end();
  });

  const setSwitch = (value: boolean) =>
    pool.query(
      `INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at) VALUES ($1, $2, 1, $3::uuid, now() - interval '1 hour')
       ON CONFLICT (setting_key) DO UPDATE SET bool_value = EXCLUDED.bool_value, version = app.system_settings.version + 1`,
      [KEY, value, userId],
    );

  async function turnOffWhileBlocked(): Promise<{ blocked: boolean }> {
    const client = await pool.connect();
    try {
      await client.query(`SET lock_timeout = '300ms'`);
      await client.query('UPDATE app.system_settings SET bool_value = false WHERE setting_key = $1', [KEY]);
      return { blocked: false };
    } catch (error) {
      return { blocked: (error as { code?: string }).code === '55P03' };
    } finally {
      client.release();
    }
  }

  async function queueJob(): Promise<void> {
    await transactions().withTransaction((context) =>
      new EinvoiceRepository().insert(context, config(), [{ topupId: randomUUID(), sourceKind: 'SHOP_TOPUP', amountVnd: 100000, paidAtIso: new Date().toISOString() }]),
    );
  }

  function service(repository: EinvoiceRepository, create: EinvoiceClient['create'], enqueue: (context: unknown) => Promise<void> = async () => undefined): EinvoiceService {
    const client: EinvoiceClient = { authorize: async () => null, create, checkCreation: async () => ({ kind: 'PENDING' }), lookup: async () => ({ kind: 'NOT_FOUND' }), ...accountParts };
    return new EinvoiceService(transactions(), repository, { enqueue } as never, client, new SystemSettingsReader(transactions(), new SystemSettingsRepository()), new EinvoiceAccountSource(client), buyerSource());
  }

  const states = async () => (await pool.query<{ state: string }>('SELECT state FROM app.einvoice_jobs')).rows.map((row) => row.state);

  it('a switch turned off and committed before the send is stored stops the send and leaves the job PENDING', async () => {
    await setSwitch(true);
    await queueJob();
    let posts = 0;
    await setSwitch(false);
    await service(new EinvoiceRepository(), async () => ((posts += 1), { kind: 'ACCEPTED', trackingCode: 'T' })).runOnce(ENV);
    expect(posts).toBe(0);
    expect(await states()).toEqual(['PENDING']);
  });

  it('turning the switch off waits for a send being stored, and that send is treated as already sent', async () => {
    await setSwitch(true);
    await queueJob();
    let posts = 0;
    const repository = new PausingRepository();
    const run = service(repository, async () => ((posts += 1), { kind: 'ACCEPTED', trackingCode: 'T' })).runOnce(ENV);
    try {
      await repository.reached;
      expect(await turnOffWhileBlocked()).toEqual({ blocked: true });
    } finally {
      repository.release();
    }
    await run;
    expect(posts).toBe(1);
    expect(await states()).toEqual(['SUBMITTED']);
    expect(await turnOffWhileBlocked()).toEqual({ blocked: false });
  });

  it('a switch turned off before the queueing step creates no job, and one cannot be turned off between its reading and the queueing', async () => {
    await setSwitch(true);
    let enqueued = 0;
    let during: { blocked: boolean } | undefined;
    await service(new EinvoiceRepository(), async () => ({ kind: 'NOT_SENT' }), async () => {
      enqueued += 1;
      during = await turnOffWhileBlocked();
    }).runOnce(ENV);
    expect([enqueued, during]).toEqual([1, { blocked: true }]);
    await setSwitch(false);
    enqueued = 0;
    await service(new EinvoiceRepository(), async () => ({ kind: 'NOT_SENT' }), async () => {
      enqueued += 1;
    }).runOnce(ENV);
    expect(enqueued).toBe(0);
  });

  it('never claims a PENDING job of an earlier run with the switch off', async () => {
    await setSwitch(false);
    await queueJob();
    let posts = 0;
    await service(new EinvoiceRepository(), async () => ((posts += 1), { kind: 'ACCEPTED', trackingCode: 'T' })).runOnce(ENV);
    expect([posts, await states()]).toEqual([0, ['PENDING']]);
    const job: EinvoiceJob | null = await transactions().withTransaction((context) => new EinvoiceRepository().claimNext(context, 'SANDBOX', false));
    expect(job).toBeNull();
  });
});
