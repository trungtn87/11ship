import { Pool, PoolConfig } from 'pg';
import { safeErrorCode } from '../common/safe-error';
import { DatabaseConfig } from '../config/app-config';
import { StartupConfigError } from '../config/startup-config-error';
import { JsonLogger } from '../logging/json-logger';
import { databaseUrlHasQuery } from './tls-config';

export function buildPoolOptions(config: DatabaseConfig): PoolConfig {
  const options: PoolConfig = {
    connectionString: config.url,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectTimeoutMs,
    query_timeout: config.queryTimeoutMs,
    statement_timeout: config.statementTimeoutMs,
    idleTimeoutMillis: 30_000,
  };

  if (config.tls !== undefined) {
    if (databaseUrlHasQuery(config.url)) {
      throw new StartupConfigError(['DATABASE_URL']);
    }
    options.ssl = { ca: config.tls.ca, rejectUnauthorized: true };
  }

  return options;
}

export function createPool(config: DatabaseConfig, logger: JsonLogger): Pool {
  const pool = new Pool(buildPoolOptions(config));

  pool.on('error', (error: Error) => {
    logger.log('error', 'db_pool_error', { code: safeErrorCode(error) });
  });

  return pool;
}
