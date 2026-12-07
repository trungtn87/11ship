import { ClientWebConfig } from '../config/client-web-config';

export const CLIENT_WEB_CORS_PREFIXES: readonly string[] = [
  'client-auth',
  'auth/phone-verifications',
  'onboarding/shop',
  'onboarding/driver',
  'driver/me',
  'shop/me',
  'menu-categories',
  'menu-images',
];

export const CLIENT_WEB_ALLOWED_METHODS = 'GET, POST, PUT, OPTIONS';
export const CLIENT_WEB_ALLOWED_HEADERS = 'Authorization, Content-Type, Idempotency-Key';
const PREFLIGHT_MAX_AGE_SECONDS = '600';

interface CorsRequest {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

interface CorsResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(): unknown;
}

export function clientWebCorsMiddleware(config: ClientWebConfig) {
  const allowed: ReadonlySet<string> = new Set(config.allowedOrigins);
  return (request: CorsRequest, response: CorsResponse, next: () => void): void => {
    response.setHeader('Vary', 'Origin');
    const origin = request.headers['origin'];
    if (typeof origin !== 'string' || !allowed.has(origin)) {
      next();
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    if (request.method === 'OPTIONS' && request.headers['access-control-request-method'] !== undefined) {
      response.setHeader('Access-Control-Allow-Methods', CLIENT_WEB_ALLOWED_METHODS);
      response.setHeader('Access-Control-Allow-Headers', CLIENT_WEB_ALLOWED_HEADERS);
      response.setHeader('Access-Control-Max-Age', PREFLIGHT_MAX_AGE_SECONDS);
      response.statusCode = 204;
      response.end();
      return;
    }
    next();
  };
}
