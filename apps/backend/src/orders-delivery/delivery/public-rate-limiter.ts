export const PUBLIC_TRACKING_LIMIT = 60;
export const PUBLIC_TRACKING_WINDOW_MS = 60_000;
export const PUBLIC_TRACKING_MAX_IDENTITIES = 10_000;
export const PUBLIC_TRACKING_PURGE_BATCH = 8;
export const PUBLIC_TRACKING_OVERFLOW_FACTOR = 10;

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

const ALLOWED: RateDecision = { allowed: true, retryAfterSeconds: 1 };

function secondsUntil(resetAt: number, now: number): number {
  return Math.max(1, Math.ceil((resetAt - now) / 1000));
}

export class PublicRateLimiter {
  readonly #buckets = new Map<string, Bucket>();
  #overflow: Bucket | undefined;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly limit: number = PUBLIC_TRACKING_LIMIT,
    private readonly windowMs: number = PUBLIC_TRACKING_WINDOW_MS,
    private readonly maxIdentities: number = PUBLIC_TRACKING_MAX_IDENTITIES,
    private readonly purgeBatch: number = PUBLIC_TRACKING_PURGE_BATCH,
  ) {}

  get size(): number {
    return this.#buckets.size;
  }

  allow(identity: string): boolean {
    return this.take(identity).allowed;
  }

  take(identity: string): RateDecision {
    const now = this.now();
    this.#purgeExpired(now);

    const bucket = this.#buckets.get(identity);
    if (bucket !== undefined && now < bucket.resetAt) {
      bucket.count += 1;
      return bucket.count <= this.limit ? ALLOWED : { allowed: false, retryAfterSeconds: secondsUntil(bucket.resetAt, now) };
    }

    if (bucket !== undefined) {
      this.#buckets.delete(identity);
    } else if (this.#buckets.size >= this.maxIdentities && !this.#dropExpiredHead(now)) {
      return this.#takeOverflow(now);
    }
    this.#buckets.set(identity, { count: 1, resetAt: now + this.windowMs });
    return ALLOWED;
  }

  #takeOverflow(now: number): RateDecision {
    let overflow = this.#overflow;
    if (overflow === undefined || now >= overflow.resetAt) {
      overflow = { count: 0, resetAt: now + this.windowMs };
      this.#overflow = overflow;
    }
    overflow.count += 1;
    if (overflow.count <= this.limit * PUBLIC_TRACKING_OVERFLOW_FACTOR) {
      return ALLOWED;
    }
    return { allowed: false, retryAfterSeconds: secondsUntil(overflow.resetAt, now) };
  }

  #dropExpiredHead(now: number): boolean {
    const head = this.#buckets.entries().next();
    if (head.done === true || now < head.value[1].resetAt) {
      return false;
    }
    this.#buckets.delete(head.value[0]);
    return true;
  }

  #purgeExpired(now: number): void {
    let budget = this.purgeBatch;
    for (const [key, bucket] of this.#buckets) {
      if (budget === 0 || now < bucket.resetAt) {
        return;
      }
      this.#buckets.delete(key);
      budget -= 1;
    }
  }
}
