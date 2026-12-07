import { HealthFailureReason, HealthPhase } from './errors.js';

export const HEALTH_TIMEOUT_MS = 5000;
export const LIVE_PATH = '/v1/health/live';
export const READY_PATH = '/v1/health/ready';

const MAX_BODY_CHARS = 4096;

export type ProbeResult =
  | { readonly state: 'pending' }
  | { readonly state: 'skipped' }
  | { readonly state: 'ok'; readonly httpStatus: number; readonly elapsedMs: number }
  | { readonly state: 'failed'; readonly reason: HealthFailureReason; readonly httpStatus?: number; readonly elapsedMs: number };

export interface HealthSnapshot {
  readonly phase: HealthPhase;
  readonly generation: number;
  readonly live: ProbeResult;
  readonly ready: ProbeResult;
  readonly lastCheckedAt: number | undefined;
}

export interface Timers {
  set(callback: () => void, milliseconds: number): unknown;
  clear(handle: unknown): void;
  now(): number;
}

export const REAL_TIMERS: Timers = {
  set: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
  clear: (handle) => globalThis.clearTimeout(handle as Parameters<typeof clearTimeout>[0]),
  now: () => Date.now(),
};

export interface HealthOptions {
  readonly fetch: typeof fetch;
  readonly timers?: Timers;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly shouldPoll?: () => boolean;
}

const PENDING: ProbeResult = { state: 'pending' };

export function initialSnapshot(): HealthSnapshot {
  return { phase: 'checking', generation: 0, live: PENDING, ready: PENDING, lastCheckedAt: undefined };
}

export function isHealthBody(value: unknown, expected: 'ok' | 'ready'): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const data = (value as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return false;
  }
  return (data as { status?: unknown }).status === expected;
}

export function derivePhase(live: ProbeResult, ready: ProbeResult): HealthPhase {
  if (live.state === 'pending') {
    return 'checking';
  }
  if (live.state === 'failed') {
    return phaseOfReason(live.reason, false);
  }
  if (live.state !== 'ok') {
    return 'checking';
  }
  if (ready.state === 'ok') {
    return 'ready';
  }
  if (ready.state === 'failed') {
    return phaseOfReason(ready.reason, true);
  }
  return 'checking';
}

function phaseOfReason(reason: HealthFailureReason, liveWasOk: boolean): HealthPhase {
  switch (reason) {
    case 'OFFLINE':
      return 'offline';
    case 'TIMEOUT':
      return 'timeout';
    case 'NOT_READY':
      return liveWasOk ? 'backend_not_ready' : 'bad_response';
    case 'BAD_RESPONSE':
    case 'UNEXPECTED_STATUS':
      return 'bad_response';
  }
}

async function probe(
  url: string,
  expected: 'ok' | 'ready',
  options: { readonly fetch: typeof fetch; readonly timers: Timers; readonly timeoutMs: number; readonly outer: AbortSignal },
): Promise<ProbeResult> {
  const { timers, outer } = options;
  const startedAt = timers.now();
  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort();
  if (outer.aborted) {
    controller.abort();
  } else {
    outer.addEventListener('abort', onOuterAbort, { once: true });
  }

  let timeoutHandle: unknown;
  let timedOut = false;
  const deadline = new Promise<'timeout'>((resolve) => {
    timeoutHandle = timers.set(() => {
      timedOut = true;
      controller.abort();
      resolve('timeout');
    }, options.timeoutMs);
  });
  const elapsed = (): number => Math.max(0, timers.now() - startedAt);
  const failed = (reason: HealthFailureReason, httpStatus?: number): ProbeResult =>
    httpStatus === undefined ? { state: 'failed', reason, elapsedMs: elapsed() } : { state: 'failed', reason, httpStatus, elapsedMs: elapsed() };

  const attempt = async (): Promise<ProbeResult> => {
    let response: Response;
    try {
      response = await options.fetch(url, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch {
      return failed('OFFLINE');
    }
    const status = response.status;
    if (expected === 'ready' && status === 503) {
      return failed('NOT_READY', 503);
    }
    if (status !== 200) {
      return failed('UNEXPECTED_STATUS', status);
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      return failed('OFFLINE', status);
    }
    if (text.length > MAX_BODY_CHARS) {
      return failed('BAD_RESPONSE', status);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return failed('BAD_RESPONSE', status);
    }
    return isHealthBody(body, expected) ? { state: 'ok', httpStatus: status, elapsedMs: elapsed() } : failed('BAD_RESPONSE', status);
  };

  try {
    const outcome = await Promise.race([attempt(), deadline]);
    if (outcome === 'timeout' || timedOut) {
      return failed('TIMEOUT');
    }
    return outcome;
  } finally {
    timers.clear(timeoutHandle);
    outer.removeEventListener('abort', onOuterAbort);
  }
}

export type HealthListener = (snapshot: HealthSnapshot) => void;

export class HealthMonitor {
  readonly #fetch: typeof fetch;
  readonly #timers: Timers;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #intervalMs: number;
  readonly #shouldPoll: () => boolean;
  readonly #listeners = new Set<HealthListener>();
  #snapshot: HealthSnapshot = initialSnapshot();
  #generation = 0;
  #controller: AbortController | undefined;
  #running = false;
  #pollHandle: unknown;

  constructor(options: HealthOptions) {
    this.#fetch = options.fetch;
    this.#timers = options.timers ?? REAL_TIMERS;
    this.#baseUrl = options.baseUrl ?? '';
    this.#timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
    this.#intervalMs = options.intervalMs ?? 0;
    this.#shouldPoll = options.shouldPoll ?? (() => true);
  }

  snapshot(): HealthSnapshot {
    return this.#snapshot;
  }

  subscribe(listener: HealthListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  start(): void {
    this.#running = true;
    void this.check();
  }

  stop(): void {
    this.#running = false;
    this.#clearPoll();
    this.#invalidate();
  }

  async check(): Promise<HealthSnapshot> {
    this.#clearPoll();
    const generation = this.#invalidate();
    const controller = new AbortController();
    this.#controller = controller;
    this.#set({ phase: 'checking', generation, live: PENDING, ready: PENDING, lastCheckedAt: this.#snapshot.lastCheckedAt });

    const common = { fetch: this.#fetch, timers: this.#timers, timeoutMs: this.#timeoutMs, outer: controller.signal };
    const live = await probe(`${this.#baseUrl}${LIVE_PATH}`, 'ok', common);
    if (generation !== this.#generation) {
      return this.#snapshot;
    }
    this.#set({ phase: 'checking', generation, live, ready: PENDING, lastCheckedAt: this.#snapshot.lastCheckedAt });

    let ready: ProbeResult;
    if (live.state === 'ok') {
      ready = await probe(`${this.#baseUrl}${READY_PATH}`, 'ready', common);
      if (generation !== this.#generation) {
        return this.#snapshot;
      }
    } else {
      ready = { state: 'skipped' };
    }
    this.#set({ phase: derivePhase(live, ready), generation, live, ready, lastCheckedAt: this.#timers.now() });
    this.#schedulePoll(generation);
    return this.#snapshot;
  }

  markOffline(): void {
    const generation = this.#invalidate();
    const failed: ProbeResult = { state: 'failed', reason: 'OFFLINE', elapsedMs: 0 };
    this.#set({ phase: 'offline', generation, live: failed, ready: { state: 'skipped' }, lastCheckedAt: this.#snapshot.lastCheckedAt });
  }

  #invalidate(): number {
    this.#generation += 1;
    this.#controller?.abort();
    this.#controller = undefined;
    return this.#generation;
  }

  #set(snapshot: HealthSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of [...this.#listeners]) {
      listener(snapshot);
    }
  }

  #clearPoll(): void {
    if (this.#pollHandle !== undefined) {
      this.#timers.clear(this.#pollHandle);
      this.#pollHandle = undefined;
    }
  }

  #schedulePoll(generation: number): void {
    if (!this.#running || this.#intervalMs <= 0 || generation !== this.#generation) {
      return;
    }
    this.#pollHandle = this.#timers.set(() => {
      this.#pollHandle = undefined;
      if (!this.#running) {
        return;
      }
      if (this.#shouldPoll()) {
        void this.check();
      } else {
        this.#schedulePoll(this.#generation);
      }
    }, this.#intervalMs);
  }
}
