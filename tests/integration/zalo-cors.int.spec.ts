import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AuthApp, startAuthApp } from './support/auth-fixtures';

const ORIGIN = 'https://h5.example.vn';
const FOREIGN = 'https://evil.example.com';
const ID = '11111111-1111-4111-8111-111111111111';

const MINI_APP_PATHS: readonly [string, string][] = [
  ['GET', '/v1/menu-categories'],
  ['GET', '/v1/service-areas'],
  ['GET', '/v1/service-areas/resolve'],
  ['GET', '/v1/discovery/shops'],
  ['GET', '/v1/discovery/dishes'],
  ['GET', '/v1/discovery/rankings'],
  ['GET', `/v1/shops/${ID}`],
  ['GET', `/v1/menu-images/${ID}`],
  ['POST', '/v1/zalo/auth/login'],
  ['GET', '/v1/zalo/session/me'],
  ['POST', '/v1/zalo/session/logout'],
  ['POST', '/v1/customers/me/orders/preview'],
  ['POST', '/v1/customers/me/orders'],
  ['GET', '/v1/customers/me/orders'],
  ['GET', `/v1/customers/me/orders/${ID}`],
  ['POST', `/v1/customers/me/orders/${ID}/cancel`],
  ['POST', `/v1/customers/me/orders/${ID}/delivery/fee`],
];

const CLOSED_PATHS: readonly [string, string][] = [
  ['GET', '/v1/customers/me/cart'],
  ['POST', `/v1/customers/me/orders/${ID}/edit`],
  ['POST', `/v1/customers/me/orders/${ID}/reorder`],
  ['GET', '/v1/customers/me/addresses'],
  ['GET', '/v1/customers/me/deliveries'],
  ['POST', '/v1/client-auth/login'],
  ['GET', '/v1/admin/shops'],
];

describe('Zalo Mini App CORS', () => {
  let app: AuthApp;
  let previous: string | undefined;

  beforeAll(async () => {
    previous = process.env.ZALO_MINIAPP_ALLOWED_ORIGINS;
    process.env.ZALO_MINIAPP_ALLOWED_ORIGINS = ORIGIN;
    app = await startAuthApp({}, { relaxTimeouts: true, configOverride: { host: '0.0.0.0' } });
  });

  afterAll(async () => {
    await app.close();
    if (previous === undefined) {
      delete process.env.ZALO_MINIAPP_ALLOWED_ORIGINS;
    } else {
      process.env.ZALO_MINIAPP_ALLOWED_ORIGINS = previous;
    }
  });

  const preflight = (path: string, method: string, origin: string): Promise<Response> =>
    fetch(`${app.running.baseUrl}${path}`, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': method, 'access-control-request-headers': 'authorization,idempotency-key,content-type' },
    });

  it('answers the Zalo origin preflight with 204 on every route the Mini App calls', async () => {
    for (const [method, path] of MINI_APP_PATHS) {
      const response = await preflight(path, method, ORIGIN);
      expect([path, response.status, response.headers.get('access-control-allow-origin')]).toEqual([path, 204, ORIGIN]);
      const allowed = response.headers.get('access-control-allow-headers') ?? '';
      for (const name of ['Authorization', 'Idempotency-Key', 'Content-Type']) {
        expect([path, allowed.includes(name)]).toEqual([path, true]);
      }
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    }
  });

  it('gives a foreign origin nothing on those routes', async () => {
    for (const [method, path] of MINI_APP_PATHS) {
      const response = await preflight(path, method, FOREIGN);
      expect([path, response.headers.get('access-control-allow-origin')]).toEqual([path, null]);
    }
  });

  it('keeps cart, edit, reorder, addresses, deliveries, phone-app auth and admin closed to the Zalo origin', async () => {
    for (const [method, path] of CLOSED_PATHS) {
      const response = await preflight(path, method, ORIGIN);
      expect([path, response.headers.get('access-control-allow-origin')]).toEqual([path, null]);
    }
  });
});
