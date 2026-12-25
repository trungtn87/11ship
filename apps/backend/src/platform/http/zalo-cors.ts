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

export const ZALO_ORDER_CORS_PREFIX = 'customers/me/orders';

const ZALO_ORDER_SUBPATH = /^(?:\/?|\/preview\/?|\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/cancel|\/delivery\/fee)?\/?)(?:\?.*)?$/i;

export function isZaloOrderSubpath(subpath: string): boolean {
  return ZALO_ORDER_SUBPATH.test(subpath);
}

interface UrlRequest {
  readonly url?: string;
}

export function onlyZaloOrderRoutes<R, S>(middleware: (request: R, response: S, next: () => void) => void): (request: R & UrlRequest, response: S, next: () => void) => void {
  return (request, response, next) => {
    if (isZaloOrderSubpath(request.url ?? '')) {
      middleware(request, response, next);
      return;
    }
    next();
  };
}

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
