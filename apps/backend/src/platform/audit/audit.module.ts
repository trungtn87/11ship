import { Module } from '@nestjs/common';
import { Pool } from 'pg';
import { DATABASE_POOL } from '../database/database.constants';
import { JsonLogger } from '../logging/json-logger';
import { APP_LOGGER } from '../logging/logging.module';
import { poolClientSource } from '../transaction/pg-client-source';
import { AuditWriter } from './audit-writer';
import { StandaloneAuditRecorder } from './standalone-audit-recorder';

@Module({
  providers: [
    {
      provide: AuditWriter,
      useFactory: () => new AuditWriter(),
    },
    {
      provide: StandaloneAuditRecorder,
      inject: [DATABASE_POOL, AuditWriter, APP_LOGGER],
      useFactory: (pool: Pool, writer: AuditWriter, logger: JsonLogger) =>
        new StandaloneAuditRecorder(poolClientSource(pool), writer, logger),
    },
  ],
  exports: [AuditWriter, StandaloneAuditRecorder],
})
export class AuditModule {}
