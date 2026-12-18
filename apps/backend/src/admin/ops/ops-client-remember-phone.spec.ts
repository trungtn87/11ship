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

async function check(reader: { isEnabled: (key: string) => Promise<boolean> }): Promise<{ status: number; data: Record<string, unknown> }> {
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
  const response = await fetch(`${await app.getUrl()}/v1/app-updates/check?component=FOOD&version_code=1`);
  const body = (await response.json()) as { data: Record<string, unknown> };
  return { status: response.status, data: body.data };
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /v1/app-updates/check: remember_phone_enabled', () => {
  it('reports the stored value and keeps the old fields', async () => {
    const asked: string[] = [];
    const result = await check({ isEnabled: async (key) => (asked.push(key), true) });
    expect(asked).toEqual(['remember_phone_enabled']);
    expect(result).toEqual({ status: 200, data: { update_available: false, latest_version_code: 7, wallet_ui_enabled: true, remember_phone_enabled: true } });
  });

  it('is false when the setting has no row (the reader answers its default)', async () => {
    const result = await check({ isEnabled: async () => false });
    expect(result.status).toBe(200);
    expect(result.data.remember_phone_enabled).toBe(false);
  });

  it('is false and still answers 200 when the database read fails', async () => {
    const result = await check({
      isEnabled: async () => {
        throw new Error('connection lost');
      },
    });
    expect(result).toEqual({ status: 200, data: { update_available: false, latest_version_code: 7, wallet_ui_enabled: true, remember_phone_enabled: false } });
  });
});
