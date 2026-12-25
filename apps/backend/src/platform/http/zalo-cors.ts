import { parseAllowedOrigins } from '../config/client-web-config';
import { StartupConfigError } from '../config/startup-config-error';

export const ZALO_MINIAPP_ALLOWED_ORIGINS_ENV = 'ZALO_MINIAPP_ALLOWED_ORIGINS';

export const ZALO_CORS_PREFIXES: readonly string[] = [
  'zalo',
  'discovery',
  'shops',
  'service-areas',
  'menu-categories',
  'menu-images',
];

export function zaloAllowedOrigins(env: Readonly<Record<string, string | undefined>>): readonly string[] | undefined {
  const raw = env[ZALO_MINIAPP_ALLOWED_ORIGINS_ENV];
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const origins = parseAllowedOrigins(raw);
  if (origins === undefined || !origins.every((origin) => origin.startsWith('https://'))) {
    throw new StartupConfigError([ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]);
  }
  return origins;
}
