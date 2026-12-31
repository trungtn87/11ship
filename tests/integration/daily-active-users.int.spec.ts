import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Pool } from 'pg';
import { DailyActiveRecorder } from '../../apps/backend/src/accounts/daily-active/daily-active-recorder';
import { DailyActiveReader } from '../../apps/backend/src/admin/business-dashboard/daily-active-reader';
import { poolClientSource } from '../../apps/backend/src/platform/transaction/pg-client-source';
import { loadIntegrationConfig } from './support/test-helpers';
import { managerFor, testPool } from './support/transaction-fixtures';

const NOON = Date.parse('2031-03-10T05:00:00Z');
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('app.daily_active_users on PostgreSQL', () => {
  let pool: Pool;
  const users: string[] = [];
  const manager = () => managerFor(poolClientSource(pool), { timeoutMs: 20_000 });
  const user = () => {
    const id = randomUUID();
    users.push(id);
    return id;
  };
  const recorderAt = (at: number) => {
    const recorder = new DailyActiveRecorder(manager());
    recorder.clock = () => at;
    return recorder;
  };
  const rowsOf = async (id: string) =>
    (await pool.query<{ day: string; role: string; app: string }>('SELECT day::text AS day, role, app FROM app.daily_active_users WHERE user_id = $1::uuid ORDER BY day, role, app', [id])).rows;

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
    recorderAt(NOON).note(principal);
    recorderAt(NOON).note(principal);
    await settle();
    expect(await rowsOf(id)).toEqual([{ day: '2031-03-10', role: 'CUSTOMER', app: 'FOOD' }]);
  });

  it('many concurrent requests of the same user and day leave one row', async () => {
    const id = user();
    const principal = { sessionId: randomUUID(), userId: id, activeRole: 'SHOP', app: 'SHIP' };
    for (let i = 0; i < 12; i += 1) recorderAt(NOON).note(principal);
    await settle();
    expect(await rowsOf(id)).toEqual([{ day: '2031-03-10', role: 'SHOP', app: 'SHIP' }]);
  });

  it('a user with two roles and apps is counted once in each group and once in the day total', async () => {
    const both = user();
    const alone = user();
    const recorder = recorderAt(NOON);
    recorder.note({ sessionId: randomUUID(), userId: both, activeRole: 'CUSTOMER', app: 'FOOD' });
    recorder.note({ sessionId: randomUUID(), userId: both, activeRole: 'SHOP', app: 'SHIP' });
    recorder.note({ sessionId: randomUUID(), userId: alone, activeRole: 'CUSTOMER', app: 'FOOD' });
    await settle();
    const out = await manager().withTransaction((context) => new DailyActiveReader().summary(context, NOON));
    const today = (out.days as Array<Record<string, number | string>>).find((d) => d.day === '2031-03-10');
    expect(today).toMatchObject({ customer: 3, shop: 2, driver: 0, total: 4 });
  });

  it('a day without any record reads as zero and the Vietnam midnight splits the days', async () => {
    const id = user();
    const before = Date.parse('2031-03-14T16:59:59Z');
    const after = Date.parse('2031-03-14T17:00:00Z');
    const principal = { sessionId: randomUUID(), userId: id, activeRole: 'DRIVER', app: 'SHIP' };
    const recorder = recorderAt(before);
    recorder.note(principal);
    recorder.clock = () => after;
    recorder.note(principal);
    await settle();
    expect((await rowsOf(id)).map((r) => r.day)).toEqual(['2031-03-14', '2031-03-15']);
    const empty = await manager().withTransaction((context) => new DailyActiveReader().summary(context, Date.parse('2031-06-01T05:00:00Z')));
    expect((empty.days as Array<Record<string, number>>).every((d) => d.total === 0)).toBe(true);
  });
});
