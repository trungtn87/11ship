import { Inject, Injectable, Optional } from '@nestjs/common';
import { startOfVietnamDay, vietnamDay } from '../../admin/admin-m12/vietnam-time';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AuthPrincipal } from '../auth/auth-principal';

export const DAILY_ACTIVE_ROLES = ['CUSTOMER', 'SHOP', 'DRIVER'] as const;
const MAX_REMEMBERED = 50_000;
const COOLDOWN_MS = 30_000;

@Injectable()
export class DailyActiveRecorder {
  private readonly seen = new Set<string>();
  private seenDay = '';

  constructor(
    private readonly transactions: TransactionManager,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {}

  clock: () => number = Date.now;
  private lastWarnAt = 0;
  private pausedUntil = 0;

  note(principal: Pick<AuthPrincipal, 'sessionId' | 'userId' | 'activeRole' | 'app'>): void {
    const role = principal.activeRole;
    const app = principal.app;
    if (role === null || app === undefined || !(DAILY_ACTIVE_ROLES as readonly string[]).includes(role)) {
      return;
    }
    if (this.clock() < this.pausedUntil) {
      return;
    }
    const day = vietnamDay(startOfVietnamDay(this.clock()));
    if (day !== this.seenDay) {
      this.seen.clear();
      this.seenDay = day;
    }
    const key = `${principal.sessionId}|${role}|${app}`;
    if (this.seen.has(key)) {
      return;
    }
    if (this.seen.size >= MAX_REMEMBERED) {
      this.seen.clear();
    }
    this.seen.add(key);
    void this.write(day, principal.userId, role, app).catch((error: unknown) => {
      this.seen.delete(key);
      const at = this.clock();
      this.pausedUntil = at + COOLDOWN_MS;
      if (at - this.lastWarnAt >= 60_000) {
        this.lastWarnAt = at;
        this.logger?.log('warn', 'daily_active_write_failed', { error_class: error instanceof Error ? error.name : 'unknown' });
      }
    });
  }

  private async write(day: string, userId: string, role: string, app: string): Promise<void> {
    await this.transactions.withTransaction(async (context) => {
      await context.query(
        `INSERT INTO app.daily_active_users (day, user_id, role, app)
         VALUES ($1::date, $2::uuid, $3, $4)
         ON CONFLICT DO NOTHING`,
        [day, userId, role, app],
      );
    });
  }
}
