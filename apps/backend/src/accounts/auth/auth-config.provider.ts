import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { AuthConfig } from '../../platform/config/auth-config';
import { StartupConfigError } from '../../platform/config/startup-config-error';

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

export function requireAuthConfig(config: AppConfig): AuthConfig {
  if (config.auth === undefined) {
    throw new StartupConfigError(['AUTH_OTP_HMAC_SECRET']);
  }
  return config.auth;
}

export const authConfigProvider = {
  provide: AUTH_CONFIG,
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig): AuthConfig => requireAuthConfig(config),
};
