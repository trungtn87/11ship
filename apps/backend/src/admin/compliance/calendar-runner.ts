import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { ComplianceRepository } from './compliance-repository';
import { CalendarRepository } from './calendar-repository';
import { todayInVietnam } from './calendar-engine';

@Injectable()
export class CalendarRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private readonly transactions: TransactionManager, private readonly company: ComplianceRepository,
    private readonly calendar: CalendarRepository, @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger) {}

  onApplicationBootstrap() {
    if (this.config.appEnv === 'test') return;
    this.timer = setInterval(() => void this.tick(), 300_000);
    this.timer.unref();
    void this.tick();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.transactions.withTransaction(async (context) => {
        await this.calendar.lock(context);
        const today = todayInVietnam(await freshClockMs(context));
        await this.calendar.refresh(context, await this.company.read(context), today);
      });
    } catch (error) {
      this.logger?.log('error', 'compliance_calendar_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
    } finally {
      this.running = false;
    }
  }
}
