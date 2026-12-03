import { describe, expect, it } from '@jest/globals';
import { ClientWebConfig } from '../config/client-web-config';
import { CLIENT_WEB_CORS_PREFIXES, clientWebCorsMiddleware } from './client-web-cors';

const CONFIG: ClientWebConfig = { allowedOrigins: ['https://food.example.vn', 'https://ship.example.vn:8443'] };
const ALLOWED = 'https://food.example.vn';
const FOREIGN = 'https://evil.example.com';

function harness(method: string, headers: Record<string, string>) {
  const sent: Record<string, string> = {};
  const response = {
    statusCode: 200,
    ended: false,
    setHeader(name: string, value: string) {
      sent[name.toLowerCase()] = value;
      return undefined;
    },
    end() {
      response.ended = true;
      return undefined;
    },
  };
  let nextCalls = 0;
  const run = () => clientWebCorsMiddleware(CONFIG)({ method, headers }, response, () => {
    nextCalls += 1;
  });
  return { run, response, sent, nextCalls: () => nextCalls };
}

describe('clientWebCorsMiddleware (CLIENT_AUTH_WEB_ENABLED=true)', () => {
  it('echoes exactly an allowed origin, varies on Origin, and never sends credentials', () => {
    const h = harness('POST', { origin: ALLOWED });
    h.run();
    expect(h.sent['access-control-allow-origin']).toBe(ALLOWED);
    expect(h.sent['vary']).toBe('Origin');
    expect(h.sent).not.toHaveProperty('access-control-allow-credentials');
    expect(h.nextCalls()).toBe(1);
  });

  it('gives a foreign origin no Access-Control-Allow-Origin, so the browser refuses the page', () => {
    for (const origin of [FOREIGN, 'https://food.example.vn.evil.com', 'https://food.example.vn:8443', 'null', 'http://food.example.vn']) {
      const h = harness('GET', { origin });
      h.run();
      expect(h.sent).not.toHaveProperty('access-control-allow-origin');
      expect(h.sent['vary']).toBe('Origin');
      expect(h.nextCalls()).toBe(1);
    }
  });

  it('sends no allow-origin for a request without an Origin header (same-origin or non-browser client)', () => {
    const h = harness('GET', {});
    h.run();
    expect(h.sent).not.toHaveProperty('access-control-allow-origin');
    expect(h.nextCalls()).toBe(1);
  });

  it('answers a preflight from an allowed origin with 204 and the allowed headers, without reaching a route', () => {
    const h = harness('OPTIONS', { origin: ALLOWED, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,idempotency-key,content-type' });
    h.run();
    expect(h.response.statusCode).toBe(204);
    expect(h.response.ended).toBe(true);
    expect(h.nextCalls()).toBe(0);
    expect(h.sent['access-control-allow-origin']).toBe(ALLOWED);
    const headers = h.sent['access-control-allow-headers'] ?? '';
    for (const name of ['Authorization', 'Content-Type', 'Idempotency-Key']) {
      expect(headers.split(', ')).toContain(name);
    }
    expect(h.sent['access-control-allow-methods']?.split(', ')).toEqual(['GET', 'POST', 'PUT', 'OPTIONS']);
    expect(h.sent).not.toHaveProperty('access-control-allow-credentials');
  });

  it('gives a foreign origin no preflight answer at all', () => {
    const h = harness('OPTIONS', { origin: FOREIGN, 'access-control-request-method': 'POST' });
    h.run();
    expect(h.response.ended).toBe(false);
    expect(h.nextCalls()).toBe(1);
    expect(h.sent).not.toHaveProperty('access-control-allow-origin');
    expect(h.sent).not.toHaveProperty('access-control-allow-headers');
  });

  it('treats an OPTIONS without Access-Control-Request-Method as an ordinary request', () => {
    const h = harness('OPTIONS', { origin: ALLOWED });
    h.run();
    expect(h.response.ended).toBe(false);
    expect(h.sent['access-control-allow-origin']).toBe(ALLOWED);
    expect(h.nextCalls()).toBe(1);
  });
});

describe('CLIENT_WEB_CORS_PREFIXES (only the routes the web client needs)', () => {
  it('lists the client, OTP, onboarding, own-shop and public-menu routes', () => {
    expect([...CLIENT_WEB_CORS_PREFIXES].sort()).toEqual(
      [
        'auth/phone-verifications',
        'client-auth',
        'driver/me',
        'menu-categories',
        'menu-images',
        'onboarding/driver',
        'onboarding/shop',
        'shop/me',
      ].sort(),
    );
  });

  it('never opens the whole legacy auth family, admin, customer, public shop or any wildcard', () => {
    for (const prefix of CLIENT_WEB_CORS_PREFIXES) {
      expect(prefix).not.toMatch(/[*?]/);
      expect(prefix.startsWith('admin')).toBe(false);
      expect(prefix.startsWith('customers')).toBe(false);
    }
    expect(CLIENT_WEB_CORS_PREFIXES).not.toContain('auth');
    expect(CLIENT_WEB_CORS_PREFIXES).not.toContain('shops');
    expect(CLIENT_WEB_CORS_PREFIXES).not.toContain('driver');
  });
});
