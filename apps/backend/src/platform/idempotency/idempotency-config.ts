
export const DEFAULT_ADVISORY_WAIT_MS = 250;
export const MIN_ADVISORY_WAIT_MS = 1;
export const MAX_ADVISORY_WAIT_MS = 5000;

export const DEFAULT_BUSINESS_LOCK_TIMEOUT_MS = 500;
export const MIN_BUSINESS_LOCK_TIMEOUT_MS = 1;
export const MAX_BUSINESS_LOCK_TIMEOUT_MS = 30_000;

export const DEFAULT_REPLAY_TTL_SECONDS = 900;
export const DEFAULT_DEDUPE_TTL_SECONDS = 604_800;
export const MIN_TTL_SECONDS = 1;
export const MAX_TTL_SECONDS = 604_800;

export interface IdempotencyConfig {
  readonly advisoryWaitMs: number;
  readonly businessLockTimeoutMs: number;
  readonly replayTtlSeconds: number;
  readonly dedupeTtlSeconds: number;
}

export interface IdempotencyTtl {
  readonly replaySeconds: number;
  readonly dedupeSeconds: number;
}

export const DEFAULT_IDEMPOTENCY_CONFIG: IdempotencyConfig = Object.freeze({
  advisoryWaitMs: DEFAULT_ADVISORY_WAIT_MS,
  businessLockTimeoutMs: DEFAULT_BUSINESS_LOCK_TIMEOUT_MS,
  replayTtlSeconds: DEFAULT_REPLAY_TTL_SECONDS,
  dedupeTtlSeconds: DEFAULT_DEDUPE_TTL_SECONDS,
});

function isIntegerIn(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isValidTtl(replaySeconds: number, dedupeSeconds: number): boolean {
  return (
    isIntegerIn(replaySeconds, MIN_TTL_SECONDS, MAX_TTL_SECONDS) &&
    isIntegerIn(dedupeSeconds, MIN_TTL_SECONDS, MAX_TTL_SECONDS) &&
    replaySeconds <= dedupeSeconds
  );
}

export function assertIdempotencyConfig(config: IdempotencyConfig): void {
  if (
    !isIntegerIn(config.advisoryWaitMs, MIN_ADVISORY_WAIT_MS, MAX_ADVISORY_WAIT_MS) ||
    !isIntegerIn(config.businessLockTimeoutMs, MIN_BUSINESS_LOCK_TIMEOUT_MS, MAX_BUSINESS_LOCK_TIMEOUT_MS) ||
    !isValidTtl(config.replayTtlSeconds, config.dedupeTtlSeconds)
  ) {
    throw new RangeError('invalid idempotency configuration');
  }
}
