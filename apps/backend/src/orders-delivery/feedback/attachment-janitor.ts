import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { DEFAULT_OPS_CONFIG } from '../../platform/config/ops-config';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { orphanRetentionSeconds } from '../../platform/shared/orphan-retention';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ComplaintRepository } from './complaint-repository';
import { UNLINKED_ATTACHMENT_TTL_HOURS } from './feedback-constants';
import { FeedbackRecorder } from './feedback-recorder';

const BATCH = 200;
const MAX_BATCHES_PER_RUN = 25;
const EVERY_MS = 60 * 60_000;

@Injectable()
export class AttachmentJanitor {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly complaints: ComplaintRepository,
    private readonly recorder: FeedbackRecorder,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async runOnce(): Promise<{ count: number; bytes: number }> {
    const total = { count: 0, bytes: 0 };
    const retentionSeconds = orphanRetentionSeconds(this.config.idempotency.replayTtlSeconds, UNLINKED_ATTACHMENT_TTL_HOURS * 3600);
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const removed = await this.transactions.withTransaction(async (context) => {
        const done = await this.complaints.purgeOrphanAttachments(context, BATCH, retentionSeconds);
        if (done.count > 0) {
          await this.recorder.orphanPicturesPurged(context, randomUUID(), done, retentionSeconds);
        }
        return done;
      });
      total.count += removed.count;
      total.bytes += removed.bytes;
      if (removed.count < BATCH) {
        break;
      }
    }
    return total;
  }
}

@Injectable()
export class AttachmentJanitorRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;

  constructor(
    private readonly janitor: AttachmentJanitor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  onApplicationBootstrap(): void {
    if (!(this.config.ops ?? DEFAULT_OPS_CONFIG).collectorEnabled) {
      return;
    }
    this.#timer = setInterval(() => void this.tick(), EVERY_MS);
    this.#timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  async tick(): Promise<void> {
    if (this.#running) {
      return;
    }
    this.#running = true;
    try {
      await this.janitor.runOnce();
    } catch (error) {
      this.logger?.log('error', 'complaint_picture_janitor_failed', { code: safeErrorCode(error) });
    } finally {
      this.#running = false;
    }
  }
}
