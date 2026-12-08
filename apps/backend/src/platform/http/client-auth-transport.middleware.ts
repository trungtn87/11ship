
interface MiddlewareResponse {
  setHeader(name: string, value: string): unknown;
}

export const CLIENT_AUTH_ROUTE_PREFIX = 'client-auth';

export const CLIENT_PROFILE_ROUTE_PREFIXES: readonly string[] = ['customer/me/profile', 'customers/me', 'driver/me', 'onboarding/shop/service-areas'];

export function clientAuthTransportMiddleware(_request: unknown, response: MiddlewareResponse, next: () => void): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}
