import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { AdminActivationConfig } from '../../platform/config/admin-activation-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';

export const ADMIN_ACTIVATION_CONFIG = Symbol('ADMIN_ACTIVATION_CONFIG');

export function requireAdminActivationConfig(config: AppConfig): AdminActivationConfig {
  if (config.adminActivation === undefined) {
    throw new StartupConfigError(['ADMIN_ACTIVATION_ENABLED']);
  }
  return config.adminActivation;
}

export const adminActivationConfigProvider = {
  provide: ADMIN_ACTIVATION_CONFIG,
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig): AdminActivationConfig => requireAdminActivationConfig(config),
};
