import { ClientWebConfig } from '../config/client-web-config';

// CORS of the web client (CLIENT_AUTH_WEB_ENABLED=true, Owner exception). Installed by configureApp ONLY when the switch is on, and
// ONLY on the whole-segment prefixes below; every other route keeps sending no CORS header at all.
//
// The rules, in order, for a request on one of these prefixes:
//  - the Origin must be exactly one of the configured origins (never '*', never 'null', never a pattern); anything else gets no
//    Access-Control-Allow-Origin header, so the browser refuses to hand the response to the page;
//  - no credentials: Access-Control-Allow-Credentials is never sent. The session is a Bearer token kept by the page, never a cookie;
//  - a preflight (OPTIONS with Access-Control-Request-Method) from an allowed origin is answered here with 204 and the allowed
//    methods and headers (Authorization, Content-Type, Idempotency-Key); it never reaches a route.
// The middleware decides nothing about the user: authentication, roles and rate limits stay in the routes and their services.

/**
 * The routes a browser page may call from an allowed origin. Whole path segments under /v1 (Express matches a prefix on segments,
 * so 'shop/me' covers /v1/shop/me and /v1/shop/me/...; it does not cover /v1/shop/menu-anything).
 */
export const CLIENT_WEB_CORS_PREFIXES: readonly string[] = [
  'client-auth', // register, login, me, context, logout, change-password, config
  'auth/phone-verifications', // the OTP request, status and verify routes that prove the phone at registration
  'onboarding/shop', // the shop owner's registration wizard
  'onboarding/driver', // the shipper's registration
  'driver/me', // the shipper's own profile and onboarding (the /v1/driver/me family, not the delivery or wallet routes)
  'shop/me', // the shop owner's own shop, location, menu, menu images, orders and deliveries
  'menu-categories', // the public menu categories
  'menu-images', // a public dish picture by its unguessable id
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
    // The answer depends on Origin for every request on these prefixes, so caches must key on it.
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
