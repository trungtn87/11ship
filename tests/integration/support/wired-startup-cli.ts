import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../apps/backend/src/app.module';
import { formatInvalidConfigMessage, loadConfig } from '../../../apps/backend/src/platform/config/app-config';
import { describeStartupFailure } from '../../../apps/backend/src/platform/config/startup-failure';
import { IdempotencyModule } from '../../../apps/backend/src/platform/idempotency/idempotency.module';
import { JsonLogger } from '../../../apps/backend/src/platform/logging/json-logger';

async function bootstrap(): Promise<void> {
  const result = loadConfig(process.env);
  if (!result.ok) {
    process.stderr.write(`${formatInvalidConfigMessage(result.invalid)}\n`);
    process.exitCode = 1;
    return;
  }

  @Module({ imports: [AppModule.register({ config: result.config, logger: new JsonLogger(() => undefined) }), IdempotencyModule] })
  class WiredModule {}

  const context = await NestFactory.createApplicationContext(WiredModule, {
    logger: false,
    abortOnError: false,
  });
  process.stdout.write('WIRED_STARTUP_OK\n');
  await context.close();
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`${describeStartupFailure(error)}\n`);
  process.exitCode = 1;
});
