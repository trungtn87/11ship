import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Pool } from 'pg';
import { DailyActiveRecorder } from '../../apps/backend/src/accounts/daily-active/daily-active-recorder';
import { DailyActiveReader } from '../../apps/backend/src/admin/business-dashboard/daily-active-reader';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { eventually } from './support/async-helpers';
import { loadIntegrationConfig, REPO_ROOT } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

const at = (day: string) => Date.parse(`${day}T05:00:00Z`);
const DOWN = readFileSync(path.join(REPO_ROOT, 'database', 'migrations', '1801872000000_daily-active-users.sql'), 'utf8').split('-- Down Migration')[1] ?? '';

describe('app.daily_active_users on PostgreSQL', () => {
  let pool: Pool;
  const users: string[] = [];
  const manager = () => managerFor(poolClientSource(pool), { timeoutMs: 20_000 });
  const user = () => {
    const id = randomUUID();
    users.push(id);
    return id;
  };
  const recorderAt = (when: number) => {
    const recorder = new DailyActiveRecorder(manager());
    recorder.clock = () => when;
    return recorder;
  };
  const rowsOf = async (id: string) =>
    (await pool.query<{ day: string; role: string; app: string }>('SELECT day::text AS day, role, app FROM app.daily_active_users WHERE user_id = $1::uuid ORDER BY day, role, app', [id])).rows;
  const waitRows = (ids: string[], expected: number) =>
    eventually(async () => {
      const result = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM app.daily_active_users WHERE user_id = ANY($1::uuid[])', [ids]);
      return Number(result.rows[0]?.n) === expected;
    }, `rows of ${ids.length} users reach ${expected}`);
  const summaryAt = (when: number) => manager().withTransaction((context) => new DailyActiveReader().summary(context, when));

  beforeAll(() => {
    pool = testPool(loadIntegrationConfig().database, { poolMax: 8 });
  });

  afterAll(async () => {
    if (pool === undefined) return;
    await pool.query('DELETE FROM app.daily_active_users WHERE user_id = ANY($1::uuid[])', [users]);
    await pool.end();
  });

  it('a second write the same day, even from another process, creates no duplicate row', async () => {
    const id = user();
    const principal = { sessionId: randomUUID(), userId: id, activeRole: 'CUSTOMER', app: 'FOOD' };
    recorderAt(at('2031-03-10')).note(principal);
    await waitRows([id], 1);
    recorderAt(at('2031-03-10')).note(principal);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await rowsOf(id)).toEqual([{ day: '2031-03-10', role: 'CUSTOMER', app: 'FOOD' }]);
  });

  it('many concurrent requests of the same user and day leave one row', async () => {
    const id = user();
    const principal = { sessionId: randomUUID(), userId: id, activeRole: 'SHOP', app: 'SHIP' };
    for (let i = 0; i < 12; i += 1) recorderAt(at('2031-03-11')).note(principal);
    await waitRows([id], 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await rowsOf(id)).toEqual([{ day: '2031-03-11', role: 'SHOP', app: 'SHIP' }]);
  });

  it('a user with two roles and apps is counted once in each group and once in the day total', async () => {
    const both = user();
    const alone = user();
    const recorder = recorderAt(at('2031-03-12'));
    recorder.note({ sessionId: randomUUID(), userId: both, activeRole: 'CUSTOMER', app: 'FOOD' });
    recorder.note({ sessionId: randomUUID(), userId: both, activeRole: 'SHOP', app: 'SHIP' });
    recorder.note({ sessionId: randomUUID(), userId: alone, activeRole: 'CUSTOMER', app: 'FOOD' });
    await waitRows([both, alone], 3);
    const today = ((await summaryAt(at('2031-03-12'))).days as Array<Record<string, number | string>>).find((d) => d.day === '2031-03-12');
    expect(today).toMatchObject({ customer: 2, shop: 1, driver: 0, total: 2 });
  });

  it('one user with the same role in two apps is counted once', async () => {
    const id = user();
    const recorder = recorderAt(at('2031-03-13'));
    recorder.note({ sessionId: randomUUID(), userId: id, activeRole: 'DRIVER', app: 'SHIP' });
    recorder.note({ sessionId: randomUUID(), userId: id, activeRole: 'DRIVER', app: 'FOOD' });
    await waitRows([id], 2);
    const today = ((await summaryAt(at('2031-03-13'))).days as Array<Record<string, number | string>>).find((d) => d.day === '2031-03-13');
    expect(today).toMatchObject({ customer: 0, shop: 0, driver: 1, total: 1 });
  });

  it('a day without any record reads as zero and the Vietnam midnight splits the days', async () => {
    const id = user();
    const principal = { sessionId: randomUUID(), userId: id, activeRole: 'DRIVER', app: 'SHIP' };
    const recorder = recorderAt(Date.parse('2031-03-14T16:59:59Z'));
    recorder.note(principal);
    await waitRows([id], 1);
    recorder.clock = () => Date.parse('2031-03-14T17:00:00Z');
    recorder.note(principal);
    await waitRows([id], 2);
    expect((await rowsOf(id)).map((r) => r.day)).toEqual(['2031-03-14', '2031-03-15']);
    const empty = await summaryAt(at('2031-06-01'));
    expect((empty.days as Array<Record<string, number>>).every((d) => d.total === 0)).toBe(true);
  });

  it('Down removes an empty table and refuses while history exists', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SAVEPOINT with_history');
      await client.query("INSERT INTO app.daily_active_users (day, user_id, role, app) VALUES ('2031-04-01', $1::uuid, 'CUSTOMER', 'FOOD')", [randomUUID()]);
      await expect(client.query(DOWN)).rejects.toThrow('Cannot remove daily active users');
      await client.query('ROLLBACK TO SAVEPOINT with_history');
      await client.query('DELETE FROM app.daily_active_users');
      await client.query(DOWN);
      const gone = await client.query("SELECT to_regclass('app.daily_active_users') AS t");
      expect(gone.rows[0]?.t).toBeNull();
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
