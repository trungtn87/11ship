
export const DEFAULT_OUTBOX_MAX_ATTEMPTS = 5;
export const MIN_OUTBOX_MAX_ATTEMPTS = 1;
export const MAX_OUTBOX_MAX_ATTEMPTS = 20;

export const DEFAULT_OUTBOX_BATCH_SIZE = 10;
export const MIN_OUTBOX_BATCH_SIZE = 1;
export const MAX_OUTBOX_BATCH_SIZE = 100;

export const DEFAULT_OUTBOX_PUBLISH_CONCURRENCY = 10;
export const MIN_OUTBOX_PUBLISH_CONCURRENCY = 1;
export const MAX_OUTBOX_PUBLISH_CONCURRENCY = 100;

export const DEFAULT_OUTBOX_PUBLISH_TIMEOUT_MS = 5000;
export const DEFAULT_OUTBOX_LEASE_MS = 30_000;
export const DEFAULT_OUTBOX_BACKOFF_BASE_MS = 1000;
export const DEFAULT_OUTBOX_BACKOFF_CAP_MS = 60_000;
export const MIN_OUTBOX_DURATION_MS = 100;
export const MAX_OUTBOX_DURATION_MS = 300_000;

export const OUTBOX_ACK_BUDGET_MS = 2000;

export interface OutboxConfig {
  readonly maxAttempts: number;
  readonly batchSize: number;
  readonly publishConcurrency: number;
  readonly publishTimeoutMs: number;
  readonly leaseMs: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
}

export const DEFAULT_OUTBOX_CONFIG: OutboxConfig = Object.freeze({
  maxAttempts: DEFAULT_OUTBOX_MAX_ATTEMPTS,
  batchSize: DEFAULT_OUTBOX_BATCH_SIZE,
  publishConcurrency: DEFAULT_OUTBOX_PUBLISH_CONCURRENCY,
  publishTimeoutMs: DEFAULT_OUTBOX_PUBLISH_TIMEOUT_MS,
  leaseMs: DEFAULT_OUTBOX_LEASE_MS,
  backoffBaseMs: DEFAULT_OUTBOX_BACKOFF_BASE_MS,
  backoffCapMs: DEFAULT_OUTBOX_BACKOFF_CAP_MS,
});

function isIntegerIn(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isValidLeaseRelation(leaseMs: number, publishTimeoutMs: number): boolean {
  return leaseMs > publishTimeoutMs + OUTBOX_ACK_BUDGET_MS;
}

export function isValidBackoffRelation(baseMs: number, capMs: number): boolean {
  return baseMs <= capMs;
}

export function assertOutboxConfig(config: OutboxConfig): void {
  if (
    !isIntegerIn(config.maxAttempts, MIN_OUTBOX_MAX_ATTEMPTS, MAX_OUTBOX_MAX_ATTEMPTS) ||
    !isIntegerIn(config.batchSize, MIN_OUTBOX_BATCH_SIZE, MAX_OUTBOX_BATCH_SIZE) ||
    !isIntegerIn(config.publishConcurrency, MIN_OUTBOX_PUBLISH_CONCURRENCY, MAX_OUTBOX_PUBLISH_CONCURRENCY) ||
    !isIntegerIn(config.publishTimeoutMs, MIN_OUTBOX_DURATION_MS, MAX_OUTBOX_DURATION_MS) ||
    !isIntegerIn(config.leaseMs, MIN_OUTBOX_DURATION_MS, MAX_OUTBOX_DURATION_MS) ||
    !isIntegerIn(config.backoffBaseMs, MIN_OUTBOX_DURATION_MS, MAX_OUTBOX_DURATION_MS) ||
    !isIntegerIn(config.backoffCapMs, MIN_OUTBOX_DURATION_MS, MAX_OUTBOX_DURATION_MS) ||
    !isValidLeaseRelation(config.leaseMs, config.publishTimeoutMs) ||
    !isValidBackoffRelation(config.backoffBaseMs, config.backoffCapMs)
  ) {
    throw new RangeError('invalid outbox configuration');
  }
}
