import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { SmsQueueService } from './sms-queue-service';

export const SMS_SWEEP_INTERVAL_MS = 30_000;

export const SMS_SWEEP_LOG_EVERY = 20;

@Injectable()
export class SmsQueueSweeper implements OnModuleInit, OnModuleDestroy {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #failures = 0;

  constructor(
    private readonly queue: SmsQueueService,
    @Inject(APP_LOGGER) private readonly logger: JsonLogger,
  ) {}

  get consecutiveFailures(): number {
    return this.#failures;
  }

  onModuleInit(): void {
    this.start(SMS_SWEEP_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    this.stop();
  }

  start(intervalMs: number): void {
    this.stop();
    this.#timer = setInterval(() => void this.runOnce(), intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  async runOnce(): Promise<void> {
    if (this.#running) {
      return;
    }
    this.#running = true;
    try {
      await this.queue.sweep();
      if (this.#failures > 0) {
        this.logger.log('info', 'sms_sweep_recovered', { status: this.#failures });
      }
      this.#failures = 0;
    } catch (error) {
      this.#failures += 1;
      if (this.#failures === 1 || this.#failures % SMS_SWEEP_LOG_EVERY === 0) {
        this.logger.log('warn', 'sms_sweep_failed', { code: safeErrorCode(error), status: this.#failures });
      }
    } finally {
      this.#running = false;
    }
  }
}
