import { describe, expect, it } from '@jest/globals';
import { StartupConfigError } from '../config/startup-config-error';
import { clientWebCorsMiddleware } from './client-web-cors';
import { isZaloOrderSubpath, onlyZaloOrderRoutes, ZALO_CORS_PREFIXES, ZALO_MINIAPP_ALLOWED_ORIGINS_ENV, zaloAllowedOrigins } from './zalo-cors';

describe('zaloAllowedOrigins', () => {
  it('is off when the variable is missing or blank', () => {
    expect(zaloAllowedOrigins({})).toBeUndefined();
    expect(zaloAllowedOrigins({ [ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]: '  ' })).toBeUndefined();
  });

  it('parses https origins and refuses anything else at startup', () => {
    expect(zaloAllowedOrigins({ [ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]: 'https://h5.example.vn, https://h5.example.vn' })).toEqual(['https://h5.example.vn']);
    expect(() => zaloAllowedOrigins({ [ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]: 'http://h5.example.vn' })).toThrow(StartupConfigError);
    expect(() => zaloAllowedOrigins({ [ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]: '*' })).toThrow(StartupConfigError);
    expect(() => zaloAllowedOrigins({ [ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]: 'http://localhost:3000' })).toThrow(StartupConfigError);
    expect(() => zaloAllowedOrigins({ [ZALO_MINIAPP_ALLOWED_ORIGINS_ENV]: 'https://h5.example.vn,http://127.0.0.1:8080' })).toThrow(StartupConfigError);
  });
});

describe('ZALO_CORS_PREFIXES', () => {
  it('opens only the Mini App routes: no admin, no phone-app auth, no customer family', () => {
    expect([...ZALO_CORS_PREFIXES].sort()).toEqual(['discovery', 'menu-categories', 'menu-images', 'service-areas', 'shops', 'zalo'].sort());
    for (const prefix of ZALO_CORS_PREFIXES) {
      expect(prefix).not.toMatch(/[*?]/);
      expect(prefix.startsWith('admin')).toBe(false);
      expect(prefix.startsWith('client-auth')).toBe(false);
    }
  });

  it('the shared middleware answers only the configured Zalo origin', () => {
    const sent: Record<string, string> = {};
    const response = { statusCode: 200, setHeader: (name: string, value: string) => void (sent[name.toLowerCase()] = value), end: () => undefined };
    let nexts = 0;
    const middleware = clientWebCorsMiddleware({ allowedOrigins: ['https://h5.example.vn'] });
    middleware({ method: 'GET', headers: { origin: 'https://evil.example.com' } }, response, () => void (nexts += 1));
    expect(sent['access-control-allow-origin']).toBeUndefined();
    middleware({ method: 'GET', headers: { origin: 'https://h5.example.vn' } }, response, () => void (nexts += 1));
    expect(sent['access-control-allow-origin']).toBe('https://h5.example.vn');
    expect(nexts).toBe(2);
  });
});

describe('Zalo order routes', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('opens exactly preview, create, list, read, cancel and the fee answer', () => {
    for (const subpath of ['', '/', '/preview', `/${ID}`, `/${ID}/cancel`, `/${ID}/delivery/fee`, '?scope=history&limit=20']) {
      expect([subpath, isZaloOrderSubpath(subpath)]).toEqual([subpath, true]);
    }
  });

  it('keeps edit, reorder, cart, address change, cancel after pickup and lookups closed', () => {
    for (const subpath of [`/${ID}/edit`, `/${ID}/reorder`, `/${ID}/edit-menu`, `/${ID}/address-change-request`, `/${ID}/cancel-after-pickup`, '/lookup', '/preview/x', '/not-a-uuid', `/${ID}/cancel/x`]) {
      expect([subpath, isZaloOrderSubpath(subpath)]).toEqual([subpath, false]);
    }
  });

  it('passes closed routes on without calling the CORS middleware', () => {
    let called = 0;
    let nexts = 0;
    const wrapped = onlyZaloOrderRoutes((_request: { url?: string }, _response: unknown, next: () => void) => {
      called += 1;
      next();
    });
    wrapped({ url: '/preview' }, {}, () => void (nexts += 1));
    wrapped({ url: `/${ID}/edit` }, {}, () => void (nexts += 1));
    expect([called, nexts]).toEqual([1, 2]);
  });
});
