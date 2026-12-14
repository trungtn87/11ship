import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { StartupDatabaseError } from '../../platform/config/startup-database-error';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { driverFailureCode, TransactionError } from '../../platform/transaction/transaction-error';
import { ADMIN_AUTH_CONFIG } from './admin-auth-config.provider';
import { AdminLimitConfigService, LimitConfigState } from './admin-limit-config-service';

const RETRY_WINDOW_MS = 300_000;
const FIRST_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
const TRANSIENT_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P03', '53300']);
const CERTIFICATE_CODE = /CERT|SIGNATURE/;

interface DatabaseFailure {
  readonly code: string;
  readonly transient: boolean;
}

function databaseFailureOf(error: unknown): DatabaseFailure | undefined {
  if (!(error instanceof TransactionError)) {
    const code = driverFailureCode(error);
    return code !== undefined && TRANSIENT_CODES.has(code) ? { code, transient: true } : undefined;
  }
  if (error.kind !== 'unavailable') {
    return undefined;
  }
  const code = error.reason === 'DEADLINE_EXCEEDED' ? 'ETIMEDOUT' : (error.causeCode ?? error.sqlState ?? error.reason);
  return { code, transient: TRANSIENT_CODES.has(code) };
}

function hintFor(code: string): string {
  if (code.startsWith('28')) {
    return 'Check the DATABASE_URL user and password.';
  }
  if (CERTIFICATE_CODE.test(code)) {
    return 'Check DB_SSL_CA_FILE and the server certificate.';
  }
  return 'Check the database configuration.';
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
        const failure = databaseFailureOf(error);
        if (failure === undefined) {
          throw error;
        }
        if (!failure.transient) {
          throw new StartupDatabaseError(`database connection failed (${failure.code}). ${hintFor(failure.code)}`);
        }
        if (performance.now() - startedAt + delayMs > RETRY_WINDOW_MS) {
          throw new StartupDatabaseError(`database unavailable (${failure.code}).`);
        }
        this.logger.log('warn', 'startup_database_unavailable', { code: failure.code, duration_ms: delayMs });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs = Math.min(delayMs * 2, MAX_RETRY_DELAY_MS);
      }
    }
  }
}
