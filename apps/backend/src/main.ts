import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { bindActivationOtpProvider } from './admin/admin-activation/activation-otp-providers';
import { bindOtpProvider } from './accounts/auth/otp-provider-binding';
import { formatInvalidConfigMessage, loadConfig } from './platform/config/app-config';
import { describeStartupFailure } from './platform/config/startup-failure';
import { installAdminWebHosting } from './platform/http/admin-web-hosting';
import { JsonLogger } from './platform/logging/json-logger';
import { createTestSmsRuntime } from './integrations/test-sms/test-sms-runtime';

async function bootstrap(): Promise<void> {
  const result = loadConfig(process.env);
  if (!result.ok) {
    process.stderr.write(`${formatInvalidConfigMessage(result.invalid)}\n`);
    process.exitCode = 1;
    return;
  }

  const { config } = result;
  const logger = new JsonLogger(undefined, process.env.M13_ERROR_LOG_PATH, {
    maxEntries: Number(process.env.M13_ERROR_LOG_MAX_ENTRIES),
    maxBytes: Number(process.env.M13_ERROR_LOG_MAX_BYTES),
    retentionDays: Number(process.env.M13_ERROR_LOG_RETENTION_DAYS),
  });

  if (config.database.tls !== undefined) {
    logger.log('info', 'db_tls_verify_full');
  }

  const testSms =
    config.testInbox === undefined
      ? undefined
      : createTestSmsRuntime({
          config: config.testInbox,
          appEnv: config.appEnv,
          host: config.host,
          databaseUrl: config.database.url,
        });

  const otpProvider = bindOtpProvider(config.appEnv, {
    smsGatewayEnabled: config.smsGateway !== undefined,
    ...(testSms?.registerProvider === undefined ? {} : { testInboxProvider: testSms.registerProvider }),
  });

  const activationOtpProvider =
    config.adminActivation === undefined || config.adminActivation.phoneVerificationMode === 'DISABLED_TEST'
      ? undefined
      : bindActivationOtpProvider(config.adminActivation, {
          smsGatewayEnabled: config.smsGateway !== undefined,
          ...(testSms?.activationProvider === undefined ? {} : { testInboxProvider: testSms.activationProvider }),
        });

  const app = await NestFactory.create(
    AppModule.register({
      config,
      logger,
      auth: { otpProvider },
      ...(activationOtpProvider === undefined ? {} : { activationOtpProvider }),
      ...(testSms === undefined ? {} : { testSms }),
    }),
    {
      logger: false,
      abortOnError: false,
    },
  );

  try {
    configureApp(app);
    if (config.adminWebHosting !== undefined) {
      installAdminWebHosting(app, { appEnv: config.appEnv });
    }
    await testSms?.start();
    app.enableShutdownHooks();
    await app.listen(config.port, config.host);
    logger.log('info', 'server_listening', { port: config.port });
  } catch (error) {
    await testSms?.stop();
    await app.close().catch(() => undefined);
    throw error;
  }
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`${describeStartupFailure(error)}\n`);
  process.exitCode = 1;
});
