
interface MiddlewareResponse {
  setHeader(name: string, value: string): unknown;
}

export const ADMIN_AUTH_ROUTE_PREFIX = 'admin-auth';
export const ADMIN_ROUTE_PREFIX = 'admin';

export function adminTransportMiddleware(_request: unknown, response: MiddlewareResponse, next: () => void): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}
