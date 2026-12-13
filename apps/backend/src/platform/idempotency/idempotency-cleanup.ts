import { TransactionRunner } from './idempotency-executor';

export const DEFAULT_CLEANUP_BATCH_SIZE = 100;
export const MAX_CLEANUP_BATCH_SIZE = 1000;

export interface CleanupResult {
  readonly replayCleared: number;
  readonly recordsDeleted: number;
}

function assertBatchSize(batchSize: number): void {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_CLEANUP_BATCH_SIZE) {
    throw new RangeError('invalid cleanup batch size');
  }
}

export class IdempotencyCleanup {
  readonly #manager: TransactionRunner;

  constructor(manager: TransactionRunner) {
    this.#manager = manager;
  }

  async clearExpiredReplay(batchSize: number = DEFAULT_CLEANUP_BATCH_SIZE): Promise<number> {
    assertBatchSize(batchSize);
    return this.#manager.withTransaction(async (context) => {
      const claimed = await context.query<{ record_id: string }>(
        `SELECT record_id
           FROM app.idempotency_records
          WHERE replay_ciphertext IS NOT NULL AND replay_expires_at <= clock_timestamp()
          ORDER BY replay_expires_at, record_id
          LIMIT $1
            FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );
      if (claimed.rows.length === 0) {
        return 0;
      }
      const updated = await context.query(
        `UPDATE app.idempotency_records
            SET replay_ciphertext = NULL, replay_iv = NULL, replay_tag = NULL
          WHERE record_id = ANY($1::uuid[])
            AND replay_ciphertext IS NOT NULL
            AND replay_expires_at <= clock_timestamp()`,
        [claimed.rows.map((row) => row.record_id)],
      );
      return updated.rowCount ?? 0;
    });
  }

  async deleteExpiredRecords(batchSize: number = DEFAULT_CLEANUP_BATCH_SIZE): Promise<number> {
    assertBatchSize(batchSize);
    return this.#manager.withTransaction(async (context) => {
      const claimed = await context.query<{ record_id: string }>(
        `SELECT record_id
           FROM app.idempotency_records
          WHERE dedupe_expires_at <= clock_timestamp()
          ORDER BY dedupe_expires_at, record_id
          LIMIT $1
            FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );
      if (claimed.rows.length === 0) {
        return 0;
      }
      const deleted = await context.query(
        `DELETE FROM app.idempotency_records
          WHERE record_id = ANY($1::uuid[])
            AND dedupe_expires_at <= clock_timestamp()`,
        [claimed.rows.map((row) => row.record_id)],
      );
      return deleted.rowCount ?? 0;
    });
  }

  async runOnce(batchSize: number = DEFAULT_CLEANUP_BATCH_SIZE): Promise<CleanupResult> {
    assertBatchSize(batchSize);
    const replayCleared = await this.clearExpiredReplay(batchSize);
    const recordsDeleted = await this.deleteExpiredRecords(batchSize);
    return { replayCleared, recordsDeleted };
  }
}
