import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';
import { FakeZaloIdentityPort } from './fake-zalo-identity-port';
import { ZaloGraphIdentityPort } from './zalo-graph-identity-port';
import { UnconfiguredZaloIdentityPort, ZALO_IDENTITY_PORT, ZaloIdentityPort } from './zalo-identity-port';

export function selectZaloIdentityPort(appEnv: AppConfig['appEnv'], adapter: string | undefined, appSecret?: string): ZaloIdentityPort {
  const wanted = adapter?.trim();
  if (wanted === undefined || wanted === '') {
    return new UnconfiguredZaloIdentityPort();
  }
  if (wanted === 'fake' && (appEnv === 'development' || appEnv === 'test')) {
    return new FakeZaloIdentityPort();
  }
  if (wanted === 'zalo') {
    const secret = appSecret?.trim();
    if (secret === undefined || secret === '') {
      throw new StartupConfigError(['ZALO_APP_SECRET_KEY']);
    }
    return new ZaloGraphIdentityPort(secret);
  }
  throw new StartupConfigError(['ZALO_IDENTITY_ADAPTER']);
}

export const zaloIdentityPortProvider = {
  provide: ZALO_IDENTITY_PORT,
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig): ZaloIdentityPort =>
    selectZaloIdentityPort(config.appEnv, process.env.ZALO_IDENTITY_ADAPTER, process.env.ZALO_APP_SECRET_KEY),
};
