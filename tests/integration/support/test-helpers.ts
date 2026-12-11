import { spawnSync, SpawnSyncReturns } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { ActivationOtpProvider } from '../../../apps/backend/src/admin/admin-activation/activation-otp-provider';
import { ActivationSmsGatewayBinding } from '../../../apps/backend/src/admin/admin-activation/activation-otp-providers';
import { AppModule } from '../../../apps/backend/src/app.module';
import { AuthModuleOptions } from '../../../apps/backend/src/accounts/auth/auth.module';
import { configureApp } from '../../../apps/backend/src/app.setup';
import {
  AppConfig,
  formatInvalidConfigMessage,
  loadConfig,
} from '../../../apps/backend/src/platform/config/app-config';
import { JsonLogger } from '../../../apps/backend/src/platform/logging/json-logger';

export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
export const COMPILED_MAIN = path.join(REPO_ROOT, '.test-dist', 'apps', 'backend', 'src', 'main.js');
export const GUARD_CLI = path.join(__dirname, 'guard-cli.js');

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function loadIntegrationConfig(): AppConfig {
  const result = loadConfig(process.env);
  if (!result.ok) {
    throw new Error(formatInvalidConfigMessage(result.invalid));
  }
  return result.config;
}

export function configWithDatabaseUrl(base: AppConfig, url: string): AppConfig {
  return { ...base, database: { ...base.database, url } };
}

export function withDatabaseName(url: string, databaseName: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

export interface RunningApp {
  app: INestApplication;
  baseUrl: string;
  logs: string[];
}

export interface StartAppOptions {
  readonly auth?: AuthModuleOptions;
  readonly activationOtpProvider?: ActivationOtpProvider | ActivationSmsGatewayBinding;
  readonly beforeListen?: (app: INestApplication) => void;
  readonly overrides?: ReadonlyArray<{ readonly provide: unknown; readonly useValue: unknown }>;
}

export const TEST_OTP_POLICY = { cooldown_seconds: 60, max_wrong_attempts: 3, phone_per_hour: 20, phone_per_day: 100, ip_per_hour: 1000, global_per_day: 10_000 } as const;

export const TEST_OTP_QUOTAS = { account_per_day: 10_000, register_subnet_per_hour: 1000 } as const;

export async function setOtpPolicy(
  url: string,
  values: Partial<Record<keyof typeof TEST_OTP_POLICY | keyof typeof TEST_OTP_QUOTAS, number>> = {},
): Promise<void> {
  const next = { ...TEST_OTP_POLICY, ...TEST_OTP_QUOTAS, ...values };
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query("SELECT to_regclass('app.otp_policy') AS t");
    if ((exists.rows[0] as { t: string | null }).t === null) {
      return;
    }
    await client.query('DELETE FROM app.otp_ip_requests');
    await client.query(
      `UPDATE app.otp_policy SET cooldown_seconds = $1, max_wrong_attempts = $2, phone_per_hour = $3, phone_per_day = $4,
              ip_per_hour = $5, global_per_day = $6, version = 1, updated_by = NULL WHERE policy_id = 1`,
      [next.cooldown_seconds, next.max_wrong_attempts, next.phone_per_hour, next.phone_per_day, next.ip_per_hour, next.global_per_day],
    );
    const quotas = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'otp_policy' AND column_name = 'register_subnet_per_hour'",
    );
    if ((quotas.rowCount ?? 0) > 0) {
      await client.query('UPDATE app.otp_policy SET account_per_day = $1, register_subnet_per_hour = $2 WHERE policy_id = 1', [
        next.account_per_day,
        next.register_subnet_per_hour,
      ]);
    }
    const failures = await client.query("SELECT to_regclass('app.client_login_failures') AS t");
    if ((failures.rows[0] as { t: string | null }).t !== null) {
      await client.query('DELETE FROM app.client_login_failures');
    }
  } finally {
    await client.end();
  }
}

export async function startApp(config: AppConfig, options: StartAppOptions = {}): Promise<RunningApp> {
  const logs: string[] = [];
  const logger = new JsonLogger((line) => {
    logs.push(line);
  });
  if (options.auth !== undefined) {
    await setOtpPolicy(config.database.url);
  }

  let builder = Test.createTestingModule({
    imports: [
      AppModule.register({
        config,
        logger,
        ...(options.auth === undefined ? {} : { auth: options.auth }),
        ...(options.activationOtpProvider === undefined ? {} : { activationOtpProvider: options.activationOtpProvider }),
      }),
    ],
  });
  for (const override of options.overrides ?? []) {
    builder = builder.overrideProvider(override.provide as never).useValue(override.useValue);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  options.beforeListen?.(app);
  await app.listen(0, '127.0.0.1');

  const address = app.getHttpServer().address() as AddressInfo;
  return { app, baseUrl: `http://127.0.0.1:${address.port}`, logs };
}

export function minimalChildEnv(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

export function runNpmScript(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): SpawnSyncReturns<string> {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath === undefined) {
    throw new Error('npm_execpath is not set. Run the tests through "npm run test:integration".');
  }
  return spawnSync(process.execPath, [npmExecPath, 'run', script, '--', ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });
}
