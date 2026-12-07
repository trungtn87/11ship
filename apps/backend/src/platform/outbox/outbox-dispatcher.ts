import { AppError } from '../common/app-errors';
import { safeErrorCode } from '../common/safe-error';
import { assertOutboxConfig, OutboxConfig } from '../config/outbox-config';
import { JsonLogger } from '../logging/json-logger';
import {
  ClaimedOutboxEvent,
  OutboxDispatchStorePort,
  OutboxFailureCode,
  OutboxLease,
} from './outbox-dispatch-store';
import { OutboxPublisher, OutboxPublishEvent } from './outbox-publisher';

export type ClaimFailure = 'CLAIM_OUTCOME_UNKNOWN' | 'CLAIM_FAILED';

export interface DispatchSummary {
  readonly stopped: boolean;
  readonly freeSlots: number;
  readonly claimLimit: number;
  readonly claimed: number;
  readonly deadMarked: number;
  readonly published: number;
  readonly retryScheduled: number;
  readonly deadAfterFailure: number;
  readonly timedOut: number;
  readonly staleNoop: number;
  readonly transitionErrors: number;
  readonly abandoned: number;
  readonly claimFailure: ClaimFailure | undefined;
}

export interface DrainResult {
  readonly drained: boolean;
  readonly unsettledPublishers: number;
  readonly cycleStillRunning: boolean;
}

export interface OutboxDispatcherOptions {
  readonly logger?: JsonLogger;
}

type PublishSettlement = 'ok' | 'failed';
type AttemptOutcome = PublishSettlement | 'timeout' | 'abandoned';

interface MutableCounts {
  claimed: number;
  deadMarked: number;
  published: number;
  retryScheduled: number;
  deadAfterFailure: number;
  timedOut: number;
  staleNoop: number;
  transitionErrors: number;
  abandoned: number;
}

function newCounts(): MutableCounts {
  return {
    claimed: 0,
    deadMarked: 0,
    published: 0,
    retryScheduled: 0,
    deadAfterFailure: 0,
    timedOut: 0,
    staleNoop: 0,
    transitionErrors: 0,
    abandoned: 0,
  };
}

function toPublishEvent(event: ClaimedOutboxEvent): OutboxPublishEvent {
  return Object.freeze({
    eventId: event.eventId,
    eventType: event.eventType,
    eventSchemaVersion: event.eventSchemaVersion,
    resourceType: event.resourceType,
    resourceId: event.resourceId,
    resourceVersion: event.resourceVersion,
    occurredAt: event.occurredAt,
    payload: event.payload,
    attemptCount: event.attemptCount,
  });
}

export class OutboxDispatcher {
  readonly #store: OutboxDispatchStorePort;
  readonly #publisher: OutboxPublisher;
  readonly #config: OutboxConfig;
  readonly #logger: JsonLogger | undefined;

  readonly #unsettled = new Map<Promise<PublishSettlement>, AbortController>();
  readonly #undecided = new Set<() => void>();
  #cycle: Promise<DispatchSummary> | undefined;
  #stopped = false;
  #abandoned = false;

  constructor(
    store: OutboxDispatchStorePort,
    publisher: OutboxPublisher,
    config: OutboxConfig,
    options: OutboxDispatcherOptions = {},
  ) {
    assertOutboxConfig(config);
    this.#store = store;
    this.#publisher = publisher;
    this.#config = config;
    this.#logger = options.logger;
  }

  get unsettledPublishCount(): number {
    return this.#unsettled.size;
  }

  get freePublishSlots(): number {
    return Math.max(0, this.#config.publishConcurrency - this.#unsettled.size);
  }

  get isStopped(): boolean {
    return this.#stopped;
  }

  dispatchOnce(): Promise<DispatchSummary> {
    if (this.#cycle !== undefined) {
      return this.#cycle;
    }
    if (this.#stopped) {
      return Promise.resolve(this.#summary(newCounts(), 0, 0, undefined));
    }
    const cycle = this.#runCycle().finally(() => {
      this.#cycle = undefined;
    });
    this.#cycle = cycle;
    return cycle;
  }

  async drain(deadlineMs: number): Promise<DrainResult> {
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 0) {
      throw new RangeError('drain deadline must be a non-negative integer');
    }
    this.#stopped = true;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => resolve('deadline'), deadlineMs);
    });
    const idle = this.#whenIdle().then(() => 'idle' as const);
    const verdict = await Promise.race([idle, deadline]);
    clearTimeout(timer);

    if (verdict === 'idle') {
      return { drained: true, unsettledPublishers: 0, cycleStillRunning: false };
    }

    this.#abandoned = true;
    const unsettledPublishers = this.#unsettled.size;
    for (const controller of this.#unsettled.values()) {
      controller.abort();
    }
    for (const abandon of [...this.#undecided]) {
      abandon();
    }
    return { drained: false, unsettledPublishers, cycleStillRunning: this.#cycle !== undefined };
  }

  async #whenIdle(): Promise<void> {
    while (this.#cycle !== undefined || this.#unsettled.size > 0) {
      const waiting: Promise<unknown>[] = [...this.#unsettled.keys()];
      if (this.#cycle !== undefined) {
        waiting.push(this.#cycle);
      }
      await Promise.all(waiting);
    }
  }

  async #runCycle(): Promise<DispatchSummary> {
    const counts = newCounts();
    const freeSlots = this.freePublishSlots;
    const claimLimit = Math.min(this.#config.batchSize, freeSlots);
    if (claimLimit === 0) {
      return this.#summary(counts, freeSlots, claimLimit, undefined);
    }

    let claimedEvents: readonly ClaimedOutboxEvent[];
    try {
      const result = await this.#store.claim(claimLimit);
      claimedEvents = result.events;
      counts.deadMarked = result.deadCount;
    } catch (error) {
      const unknown = error instanceof AppError && error.code === 'TRANSACTION_OUTCOME_UNKNOWN';
      this.#logger?.log('warn', 'outbox_claim_failed', { code: safeErrorCode(error) });
      return this.#summary(
        counts,
        freeSlots,
        claimLimit,
        unknown ? 'CLAIM_OUTCOME_UNKNOWN' : 'CLAIM_FAILED',
      );
    }

    counts.claimed = claimedEvents.length;
    if (this.#abandoned) {
      counts.abandoned = claimedEvents.length;
      return this.#summary(counts, freeSlots, claimLimit, undefined);
    }

    await Promise.all(claimedEvents.map((event) => this.#attempt(event, counts)));
    return this.#summary(counts, freeSlots, claimLimit, undefined);
  }

  async #attempt(event: ClaimedOutboxEvent, counts: MutableCounts): Promise<void> {
    const controller = new AbortController();
    let abandon: () => void = () => undefined;
    const abandoned = new Promise<'abandoned'>((resolve) => {
      abandon = () => resolve('abandoned');
    });
    this.#undecided.add(abandon);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let outcome: AttemptOutcome;
    try {
      const settled = this.#startPublish(event, controller);
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve('timeout');
        }, this.#config.publishTimeoutMs);
      });
      outcome = await Promise.race([settled, timedOut, abandoned]);
    } finally {
      clearTimeout(timer);
      this.#undecided.delete(abandon);
    }

    if (outcome === 'abandoned') {
      counts.abandoned += 1;
      return;
    }
    if (outcome === 'timeout') {
      counts.timedOut += 1;
    }
    const lease: OutboxLease = {
      eventId: event.eventId,
      lockToken: event.lockToken,
      attemptCount: event.attemptCount,
    };
    try {
      if (outcome === 'ok') {
        if (await this.#store.ack(lease)) {
          counts.published += 1;
        } else {
          counts.staleNoop += 1;
        }
        return;
      }
      const code: OutboxFailureCode = outcome === 'timeout' ? 'PUBLISH_TIMEOUT' : 'PUBLISH_FAILED';
      this.#logger?.log('warn', 'outbox_publish_failed', { code });
      const result = await this.#store.fail(lease, code);
      if (result === 'RETRY_SCHEDULED') {
        counts.retryScheduled += 1;
      } else if (result === 'DEAD') {
        counts.deadAfterFailure += 1;
      } else {
        counts.staleNoop += 1;
      }
    } catch (error) {
      counts.transitionErrors += 1;
      this.#logger?.log('warn', 'outbox_transition_failed', { code: safeErrorCode(error) });
    }
  }

  #startPublish(event: ClaimedOutboxEvent, controller: AbortController): Promise<PublishSettlement> {
    const settled: Promise<PublishSettlement> = new Promise<void>((resolve) => {
      resolve(this.#publisher.publish(toPublishEvent(event), controller.signal));
    }).then(
      () => 'ok' as const,
      () => 'failed' as const,
    );
    this.#unsettled.set(settled, controller);
    void settled.then(() => {
      this.#unsettled.delete(settled);
    });
    return settled;
  }

  #summary(
    counts: MutableCounts,
    freeSlots: number,
    claimLimit: number,
    claimFailure: ClaimFailure | undefined,
  ): DispatchSummary {
    return Object.freeze({
      stopped: this.#stopped,
      freeSlots,
      claimLimit,
      claimed: counts.claimed,
      deadMarked: counts.deadMarked,
      published: counts.published,
      retryScheduled: counts.retryScheduled,
      deadAfterFailure: counts.deadAfterFailure,
      timedOut: counts.timedOut,
      staleNoop: counts.staleNoop,
      transitionErrors: counts.transitionErrors,
      abandoned: counts.abandoned,
      claimFailure,
    });
  }
}
