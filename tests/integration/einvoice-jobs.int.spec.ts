import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { Pool } from 'pg';
import { EinvoiceClient } from '../../apps/backend/src/integrations/einvoice/einvoice-client';
import { EinvoiceConfig, readEinvoiceConfig } from '../../apps/backend/src/integrations/einvoice/einvoice-config';
import { EinvoiceJob, EinvoiceRepository } from '../../apps/backend/src/integrations/einvoice/einvoice-repository';
import { EinvoiceService } from '../../apps/backend/src/integrations/einvoice/einvoice.service';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { loadIntegrationConfig } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

const ENV = { EINVOICE_ENABLED_FROM: '2026-01-01T00:00:00Z', EINVOICE_CLIENT_ID: 'i', EINVOICE_CLIENT_SECRET: 's', EINVOICE_PROVIDER_ACCOUNT_ID: 'p', EINVOICE_SERIES: 'C26TXX' } as NodeJS.ProcessEnv;

describe('e-invoice jobs under concurrency and interruption (real PostgreSQL, independent connections)', () => {
  let pool: Pool;
  const repository = new EinvoiceRepository();
  const transactions = () => managerFor(poolClientSource(pool));
  const config = (env: NodeJS.ProcessEnv = ENV): EinvoiceConfig => {
    const settings = readEinvoiceConfig(env);
    if (settings.kind !== 'ON') throw new Error('expected ON');
    return settings.config;
  };

  beforeAll(() => {
    pool = testPool(loadIntegrationConfig().database, { poolMax: 6 });
  });
  afterEach(async () => {
    await pool.query('DELETE FROM app.einvoice_jobs');
  });
  afterAll(async () => {
    await pool.end();
  });

  async function queueJobs(count: number, env: NodeJS.ProcessEnv = ENV): Promise<string[]> {
    const ids = Array.from({ length: count }, () => randomUUID());
    await transactions().withTransaction((context) =>
      repository.insert(context, config(env), ids.map((topupId) => ({ topupId, sourceKind: 'SHOP_TOPUP', amountVnd: 100000, buyerName: 'Quán', buyerPhone: '+84900000000', paidAtIso: new Date().toISOString() }))),
    );
    return ids;
  }

  function worker(create: EinvoiceClient['create'], lookup: EinvoiceClient['lookup'] = async () => ({ kind: 'NOT_FOUND' })): EinvoiceService {
    const client: EinvoiceClient = { authorize: async () => null, create, checkCreation: async () => ({ kind: 'PENDING' }), lookup };
    return new EinvoiceService(transactions(), repository, { enqueue: async () => undefined } as never, client);
  }

  const states = async () => (await pool.query<{ state: string }>('SELECT state FROM app.einvoice_jobs ORDER BY state')).rows.map((row) => row.state);
  const due = () => pool.query('UPDATE app.einvoice_jobs SET next_attempt_at = now()');

  it('two workers send every job exactly once', async () => {
    const ids = await queueJobs(12);
    const sent: string[] = [];
    const create: EinvoiceClient['create'] = async (_config, body) => {
      sent.push(String(body.reference_code));
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { kind: 'ACCEPTED', trackingCode: 'T' };
    };
    await Promise.all([worker(create).runOnce(ENV), worker(create).runOnce(ENV)]);
    expect([...sent].sort()).toEqual([...ids].sort());
    expect(await states()).toEqual(ids.map(() => 'SUBMITTED'));
  });

  it('a send whose outcome was never stored is looked up, not sent again', async () => {
    const [topupId] = await queueJobs(1);
    let posts = 0;
    const accepted: EinvoiceClient['create'] = async () => {
      posts += 1;
      return { kind: 'ACCEPTED', trackingCode: 'T' };
    };
    const crashing = new EinvoiceRepository();
    crashing.finish = async () => {
      throw new Error('process died');
    };
    const client: EinvoiceClient = { authorize: async () => null, create: accepted, checkCreation: async () => ({ kind: 'PENDING' }), lookup: async () => ({ kind: 'NOT_FOUND' }) };
    await expect(new EinvoiceService(transactions(), crashing, { enqueue: async () => undefined } as never, client).runOnce(ENV)).rejects.toThrow('process died');
    expect(await states()).toEqual(['SENDING']);
    await worker(accepted).runOnce(ENV);
    expect(posts).toBe(1);
    await due();
    await worker(accepted).runOnce(ENV);
    expect(await states()).toEqual(['SENDING']);
    await due();
    await worker(accepted, async () => ({ kind: 'FOUND', invoice: { status: 'issued', referenceCode: topupId!, invoiceNumber: '9', totalVnd: 100000, pdfUrl: null } })).runOnce(ENV);
    expect(await states()).toEqual(['ISSUED']);
    expect(posts).toBe(1);
  });

  it('a worker that lost its claim can neither send nor overwrite the newer result', async () => {
    await queueJobs(1);
    const claim = () => transactions().withTransaction((context) => repository.claimNext(context, 'SANDBOX'));
    const stale = (await claim()) as EinvoiceJob;
    expect(await claim()).toBeNull();
    await due();
    const current = (await claim()) as EinvoiceJob;
    expect(await transactions().withTransaction((context) => repository.markSending(context, stale))).toBe(false);
    expect(await transactions().withTransaction((context) => repository.markSending(context, current))).toBe(true);
    await transactions().withTransaction((context) => repository.finish(context, stale, { state: 'PENDING' }));
    expect(await states()).toEqual(['SENDING']);
  });

  it('a sandbox job is never sent after the switch to production', async () => {
    await queueJobs(1);
    let posts = 0;
    await worker(async () => {
      posts += 1;
      return { kind: 'ACCEPTED', trackingCode: 'T' };
    }).runOnce({ ...ENV, EINVOICE_BASE_URL: 'https://einvoice-api.sepay.vn' });
    expect([posts, await states()]).toEqual([0, ['PENDING']]);
  });

  it('the down migration refuses to drop recorded jobs', async () => {
    await queueJobs(1);
    const sql = readFileSync(path.join(process.cwd(), 'database/migrations/1800662400000_einvoice-jobs.sql'), 'utf8').split('-- Down Migration')[1]!;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(sql)).rejects.toThrow('EINVOICE_JOBS_NOT_EMPTY');
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query('DELETE FROM app.einvoice_jobs');
      await client.query(sql);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await states()).toEqual(['PENDING']);
  });
});
