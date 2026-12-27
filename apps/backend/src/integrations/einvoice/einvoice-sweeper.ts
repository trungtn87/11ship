import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { EinvoiceAttentionNotifier } from './einvoice-attention-notifier';
import { EinvoiceService } from './einvoice.service';

export const EINVOICE_INTERVAL_MS = 60_000;

@Injectable()
export class EinvoiceSweeper implements OnModuleInit, OnModuleDestroy {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;

  constructor(
    private readonly job: EinvoiceService,
    private readonly notifier: EinvoiceAttentionNotifier,
    @Inject(APP_LOGGER) private readonly logger: JsonLogger,
  ) {}

  onModuleInit(): void {
    this.#timer = setInterval(() => void this.runOnce(), EINVOICE_INTERVAL_MS);
    this.#timer.unref();
  }

  onModuleDestroy(): void {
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
      if (result.outcome === 'MISCONFIGURED') {
        this.logger.log('warn', 'einvoice_misconfigured', { code: result.reason });
      } else if (result.outcome === 'OK') {
        for (const code of result.needsAttention) {
          this.logger.log('warn', 'einvoice_needs_attention', { code });
        }
        await this.notifier.notify(result.attention);
      }
    } catch (error) {
      this.logger.log('warn', 'einvoice_run_failed', { code: safeErrorCode(error) });
    } finally {
      this.#running = false;
    }
  }
}
