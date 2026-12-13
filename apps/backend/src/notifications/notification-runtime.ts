import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../platform/config/app-config';
import { JsonLogger } from '../platform/logging/json-logger';
import { APP_LOGGER } from '../platform/logging/logging.module';
import { OutboxDispatcher } from '../platform/outbox/outbox-dispatcher';
import { OutboxDispatchStore } from '../platform/outbox/outbox-dispatch-store';
import { OutboxPublisher, OutboxPublishEvent } from '../platform/outbox/outbox-publisher';
import { TransactionManager } from '../platform/transaction/transaction-manager';
import { NotificationEventService } from './notification-event-service';
import { NotificationRepository } from './notification-repository';
import { NotificationSignal } from './notification-signal';
import { PushDispatcher } from './push-dispatcher';
import { ReminderBatcher } from './reminder-batcher';

const TICK_MS = 2_000;
const RETENTION_EVERY_MS = 10 * 60_000;
const PURGE_BATCH = 500;
const BOOKKEEPING_DAYS = 35;

class ConsumerPublisher implements OutboxPublisher {
  constructor(
    private readonly events: NotificationEventService,
    private readonly signal: NotificationSignal,
  ) {}

  async publish(event: OutboxPublishEvent): Promise<void> {
    await this.events.consume(event);
    this.signal.changed();
  }
}

@Injectable()
export class NotificationRetention {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly repo: NotificationRepository,
  ) {}

  async runOnce(): Promise<{ archived: number; purged: number; bookkeeping: number }> {
    return this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      const archived = await this.repo.archiveOlderThan(context, config.visibleDays);
      const purged = await this.repo.purgeDue(context, PURGE_BATCH);
      const bookkeeping = await this.repo.purgeBookkeeping(context, BOOKKEEPING_DAYS);
      return { archived, purged, bookkeeping };
    });
  }
}

@Injectable()
export class NotificationRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly dispatcher: OutboxDispatcher;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #lastRetentionMs = 0;

  constructor(
    transactions: TransactionManager,
    events: NotificationEventService,
    private readonly signal: NotificationSignal,
    private readonly pushes: PushDispatcher,
    private readonly reminders: ReminderBatcher,
    private readonly retention: NotificationRetention,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {
    this.dispatcher = new OutboxDispatcher(new OutboxDispatchStore(transactions, config.outbox), new ConsumerPublisher(events, signal), config.outbox, logger === undefined ? {} : { logger });
  }

  onApplicationBootstrap(): void {
    if (this.config.appEnv === 'test') {
      return;
    }
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    await this.dispatcher.drain(5_000);
  }

  async tick(): Promise<void> {
    if (this.#running) {
      return;
    }
    this.#running = true;
    try {
      await this.dispatcher.dispatchOnce();
      await this.reminders.runOnce();
      await this.pushes.runOnce();
      this.signal.changed();
      if (Date.now() - this.#lastRetentionMs >= RETENTION_EVERY_MS) {
        this.#lastRetentionMs = Date.now();
        await this.retention.runOnce();
      }
    } catch (error) {
      this.logger?.log('error', 'notification_tick_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
    } finally {
      this.#running = false;
    }
  }
}

