import { describe, expect, it } from '@jest/globals';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DailyActiveRecorder } from './daily-active-recorder';

const USER = '223e4567-e89b-42d3-a456-426614174000';
const OTHER = '323e4567-e89b-42d3-a456-426614174000';

function harness(failWith?: Error) {
  const writes: unknown[][] = [];
  const logs: string[] = [];
  const store = new Set<string>();
  const attempts = { count: 0 };
  const manager = {
    withTransaction: async <T>(work: (context: TransactionContext) => Promise<T>): Promise<T> => {
      attempts.count += 1;
      if (failWith) throw failWith;
      return work({
        isActive: true,
        query: async (_sql: string, params: unknown[]) => {
          writes.push(params);
          store.add(params.join('|'));
          return { rows: [] as never[], rowCount: 1 };
        },
      });
    },
  } as unknown as TransactionManager;
  const recorder = new DailyActiveRecorder(manager, { log: (_l: string, event: string) => logs.push(event) } as never);
  let now = Date.parse('2026-12-31T05:00:00Z');
  recorder.clock = () => now;
  return { recorder, writes, logs, store, attempts, setNow: (value: string) => { now = Date.parse(value); } };
}

const principal = (extra: Record<string, unknown> = {}) => ({ sessionId: 's1', userId: USER, activeRole: 'CUSTOMER', app: 'FOOD', ...extra });
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('DailyActiveRecorder', () => {
  it('writes the Vietnam day, user, role and app once per session per day', async () => {
    const h = harness();
    h.recorder.note(principal());
    h.recorder.note(principal());
    h.recorder.note(principal());
    await settle();
    expect(h.writes).toEqual([['2026-12-31', USER, 'CUSTOMER', 'FOOD']]);
  });

  it('two concurrent requests of the same session write once', async () => {
    const h = harness();
    await Promise.all([Promise.resolve(h.recorder.note(principal())), Promise.resolve(h.recorder.note(principal()))]);
    await settle();
    expect(h.writes).toHaveLength(1);
  });

  it('writes again after the Vietnam midnight and not before it', async () => {
    const h = harness();
    h.setNow('2026-12-31T16:59:59Z');
    h.recorder.note(principal());
    h.setNow('2026-12-31T17:00:00Z');
    h.recorder.note(principal());
    await settle();
    expect(h.writes.map((w) => w[0])).toEqual(['2026-12-31', '2027-01-01']);
  });

  it('counts one user holding two roles and apps separately and ignores sessions without a business role', async () => {
    const h = harness();
    h.recorder.note(principal({ sessionId: 's1', activeRole: 'CUSTOMER', app: 'FOOD' }));
    h.recorder.note(principal({ sessionId: 's2', activeRole: 'SHOP', app: 'SHIP' }));
    h.recorder.note(principal({ sessionId: 's3', activeRole: null }));
    h.recorder.note(principal({ sessionId: 's4', activeRole: 'ADMIN' }));
    h.recorder.note(principal({ sessionId: 's5', userId: OTHER, activeRole: 'DRIVER', app: 'SHIP' }));
    await settle();
    expect(h.writes.map((w) => `${w[1] === USER ? 'a' : 'b'}:${w[2]}:${w[3]}`)).toEqual(['a:CUSTOMER:FOOD', 'a:SHOP:SHIP', 'b:DRIVER:SHIP']);
  });

  it('a database failure never throws to the caller and is logged once', async () => {
    const h = harness(new Error('db down'));
    expect(() => h.recorder.note(principal())).not.toThrow();
    await settle();
    expect(h.logs).toEqual(['daily_active_write_failed']);
    expect(h.writes).toEqual([]);
  });

  it('after a failure no write is attempted for 30 seconds, then it is retried', async () => {
    const h = harness(new Error('db down'));
    h.recorder.note(principal());
    await settle();
    expect(h.attempts.count).toBe(1);
    h.setNow('2026-12-31T05:00:29Z');
    for (let i = 0; i < 20; i += 1) h.recorder.note(principal({ sessionId: `p${i}` }));
    await settle();
    expect(h.attempts.count).toBe(1);
    h.setNow('2026-12-31T05:00:31Z');
    h.recorder.note(principal());
    await settle();
    expect(h.attempts.count).toBe(2);
  });

  it('requests keep being served while the cooldown is active', async () => {
    const h = harness(new Error('db down'));
    h.recorder.note(principal());
    await settle();
    expect(() => h.recorder.note(principal({ sessionId: 'other' }))).not.toThrow();
  });

  it('keeps writing after the memory cap is reached', async () => {
    const h = harness();
    for (let i = 0; i < 50_005; i += 1) h.recorder.note(principal({ sessionId: `s${i}` }));
    await settle();
    expect(h.writes.length).toBeGreaterThanOrEqual(50_005);
  });
});
