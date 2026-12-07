import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { SepayReconciliationService } from './sepay-reconciliation.service';

export const SEPAY_RECONCILE_INTERVAL_MS = 15 * 60_000;

@Injectable()
export class SepayReconciliationSweeper implements OnModuleInit, OnModuleDestroy {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;

  constructor(
    private readonly job: SepayReconciliationService,
    @Inject(APP_LOGGER) private readonly logger: JsonLogger,
  ) {}

  onModuleInit(): void {
    this.start(SEPAY_RECONCILE_INTERVAL_MS);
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
      const result = await this.job.runOnce(process.env);
      if (result.outcome !== 'OK' && result.outcome !== 'DISABLED') {
        this.logger.log('warn', 'sepay_reconcile_stopped', { code: result.outcome });
      }
    } catch (error) {
      this.logger.log('warn', 'sepay_reconcile_failed', { code: safeErrorCode(error) });
    } finally {
      this.#running = false;
    }
  }
}
