import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';

export const ADMIN_AUTH_CONFIG = Symbol('ADMIN_AUTH_CONFIG');

export function requireAdminAuthConfig(config: AppConfig): AdminAuthConfig {
  if (config.adminAuth === undefined) {
    throw new StartupConfigError(['ADMIN_AUTH_ENABLED']);
  }
  return config.adminAuth;
}

export const adminAuthConfigProvider = {
  provide: ADMIN_AUTH_CONFIG,
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig): AdminAuthConfig => requireAdminAuthConfig(config),
};
