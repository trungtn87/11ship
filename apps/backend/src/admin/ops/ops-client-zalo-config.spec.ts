import 'reflect-metadata';
import { afterEach, describe, expect, it } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApp } from '../../app.setup';
import { APP_CONFIG } from '../../platform/config/app-config';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { OtpClientIp } from '../../accounts/auth/otp-client-ip';
import { SystemSettingsReader } from '../system-settings/system-settings-reader';
import { OpsClientController } from './ops-client.controller';
import { OpsIngestService } from './ops-ingest-service';

let app: INestApplication | undefined;

async function start(reader: { isEnabled: (key: string) => Promise<boolean> }): Promise<string> {
  const module = await Test.createTestingModule({
    controllers: [OpsClientController],
    providers: [
      { provide: OpsIngestService, useValue: { updateCheck: async () => ({ update_available: false, latest_version_code: 7 }) } },
      { provide: APP_CONFIG, useValue: { adminAuth: { trustedProxyIps: [] }, walletUiEnabled: true } },
      { provide: OtpClientIp, useClass: OtpClientIp },
      { provide: SystemSettingsReader, useValue: reader },
      { provide: APP_LOGGER, useValue: new JsonLogger(() => undefined) },
    ],
  })
    .overrideGuard(SessionAuthGuard)
    .useValue({ canActivate: () => false })
    .compile();
  app = module.createNestApplication({ logger: false });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  return `${await app.getUrl()}/v1/zalo/config`;
}

async function check(reader: { isEnabled: (key: string) => Promise<boolean> }): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await fetch(await start(reader));
  const body = (await response.json()) as { data: Record<string, unknown> };
  return { status: response.status, data: body.data };
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /v1/zalo/config', () => {
  it('reports the stored switch', async () => {
    const asked: string[] = [];
    const result = await check({ isEnabled: async (key) => (asked.push(key), true) });
    expect(asked).toEqual(['zalo_ordering_enabled']);
    expect(result).toEqual({ status: 200, data: { ordering_enabled: true } });
  });

  it('is off when the setting has no row', async () => {
    expect(await check({ isEnabled: async () => false })).toEqual({ status: 200, data: { ordering_enabled: false } });
  });

  it('is off and still answers 200 when the database read fails', async () => {
    const result = await check({
      isEnabled: async () => {
        throw new Error('connection lost');
      },
    });
    expect(result).toEqual({ status: 200, data: { ordering_enabled: false } });
  });

  it('refuses a flood from one address', async () => {
    const url = await start({ isEnabled: async () => false });
    const statuses: number[] = [];
    for (let index = 0; index < 70; index += 1) {
      statuses.push((await fetch(url)).status);
    }
    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
    expect(statuses.slice(60)).toContain(429);
  });
});
