import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { isSqlState, isSystemErrorCode, safeErrorCode } from '../../platform/common/safe-error';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { StartupDatabaseError } from '../../platform/config/startup-database-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionError } from '../../platform/transaction/transaction-error';
import { ADMIN_AUTH_CONFIG } from './admin-auth-config.provider';
import { AdminLimitConfigService, LimitConfigState } from './admin-limit-config-service';

const RETRY_WINDOW_MS = 300_000;
const FIRST_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
const UNAVAILABLE_SQLSTATE_CLASSES: ReadonlySet<string> = new Set(['08', '40', '53', '57', '58']);

function unavailableCause(error: unknown): string | undefined {
  if (error instanceof TransactionError) {
    return error.kind === 'unavailable' ? (error.sqlState ?? error.reason) : undefined;
  }
  if (error instanceof AppError) {
    return error.code === 'TRANSACTION_OUTCOME_UNKNOWN' ? error.code : undefined;
  }
  const code: unknown = safeErrorCode(error);
  if (isSystemErrorCode(code)) {
    return code;
  }
  if (isSqlState(code)) {
    return UNAVAILABLE_SQLSTATE_CLASSES.has(code.slice(0, 2)) ? code : undefined;
  }
  return error instanceof Error && error.message === 'Query read timeout' ? 'QUERY_TIMEOUT' : undefined;
}

@Injectable()
export class AdminLimitConfigVerifier implements OnApplicationBootstrap {
  constructor(
    private readonly service: AdminLimitConfigService,
    @Inject(ADMIN_AUTH_CONFIG) private readonly config: AdminAuthConfig,
    @Inject(APP_LOGGER) private readonly logger: JsonLogger,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if ((await this.checkWhenDatabaseReady()) !== 'MATCHES') {
      throw new StartupConfigError(['ADMIN_RATE_LIMIT_HMAC_KEY', 'ADMIN_RATE_LIMIT_KEY_ID']);
    }
  }

  private async checkWhenDatabaseReady(): Promise<LimitConfigState> {
    const startedAt = performance.now();
    let delayMs = FIRST_RETRY_DELAY_MS;
    for (;;) {
      try {
        return await this.service.check(this.config.limiter);
      } catch (error) {
        const cause = unavailableCause(error);
        if (cause === undefined) {
          throw error;
        }
        if (performance.now() - startedAt + delayMs > RETRY_WINDOW_MS) {
          throw new StartupDatabaseError(cause);
        }
        this.logger.log('warn', 'startup_database_unavailable', { code: cause, duration_ms: delayMs });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs = Math.min(delayMs * 2, MAX_RETRY_DELAY_MS);
      }
    }
  }
}
