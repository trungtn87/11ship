import { Pool } from 'pg';
import { eventually } from './async-helpers';

export interface HeldLock {
  release(): Promise<void>;
}

export async function holdRowLock(pool: Pool, lockSql: string, values: unknown[]): Promise<HeldLock> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(lockSql, values);
    if (locked.rowCount !== 1) {
      throw new Error(`the lock statement matched ${String(locked.rowCount)} rows, expected exactly 1`);
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    throw error;
  }
  let released = false;
  return {
    async release(): Promise<void> {
      if (released) {
        return;
      }
      released = true;
      try {
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    },
  };
}

export async function waitForBlockedBackends(pool: Pool, minimum = 1): Promise<void> {
  await eventually(
    async () => {
      const result = await pool.query<{ n: string }>(
        `SELECT count(*)::text AS n
           FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
      );
      return Number(result.rows[0]?.n ?? '0') >= minimum;
    },
    `${String(minimum)} backend(s) waiting for a lock`,
    6000,
  );
}

export async function waitUntilDbClockPast(pool: Pool, instantSql: string, values: unknown[]): Promise<void> {
  await eventually(
    async () => {
      const result = await pool.query<{ past: boolean }>(`SELECT clock_timestamp() > (${instantSql}) AS past`, values);
      return result.rows[0]?.past === true;
    },
    'the database clock to pass the credential expiry',
    10_000,
  );
}
