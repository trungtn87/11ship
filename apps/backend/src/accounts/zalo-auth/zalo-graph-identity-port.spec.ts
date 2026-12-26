import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { ZaloGraphIdentityPort } from './zalo-graph-identity-port';

interface Seen {
  path: string;
  headers: http.IncomingHttpHeaders;
}

describe('ZaloGraphIdentityPort', () => {
  let server: http.Server;
  let origin: string;
  let seen: Seen[];
  let handler: (request: http.IncomingMessage, response: http.ServerResponse) => void;

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      seen.push({ path: request.url ?? '', headers: request.headers });
      handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    seen = [];
    handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: '1234567890', error: 0, message: 'Success' }));
    };
  });

  const port = (timeoutMs?: number): ZaloGraphIdentityPort => new ZaloGraphIdentityPort('app-secret', { origin, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  const reply = (body: string, status = 200): void => {
    handler = (_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body);
    };
  };

  it('asks for the id with the access token and the appsecret_proof of that token, and nothing else', async () => {
    await expect(port().resolveId({ accessToken: 'tok-1' })).resolves.toBe('1234567890');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toBe('/v2.0/me?fields=id');
    expect(seen[0]?.headers.access_token).toBe('tok-1');
    expect(seen[0]?.headers.appsecret_proof).toBe(createHmac('sha256', 'app-secret').update('tok-1').digest('hex'));
    expect(JSON.stringify(seen[0]?.headers)).not.toContain('app-secret');
  });

  it('asks for the phone with the phone token and the app secret, and returns the normalized Vietnamese mobile', async () => {
    reply(JSON.stringify({ data: { number: '84912345678' }, error: 0, message: 'Success' }));
    await expect(port().resolvePhone({ accessToken: 'tok-1', phoneToken: 'ph-1' })).resolves.toBe('+84912345678');
    expect(seen[0]?.path).toBe('/v2.0/me/info');
    expect(seen[0]?.headers.code).toBe('ph-1');
    expect(seen[0]?.headers.secret_key).toBe('app-secret');
  });

  it.each([
    ['a Zalo error code', JSON.stringify({ error: -124, message: 'Access token is invalid' })],
    ['no id', JSON.stringify({ error: 0 })],
    ['a numeric id', JSON.stringify({ id: 1234567890, error: 0 })],
    ['an empty id', JSON.stringify({ id: '', error: 0 })],
    ['an id with bad characters', JSON.stringify({ id: 'a b', error: 0 })],
    ['an overlong id', JSON.stringify({ id: 'a'.repeat(65), error: 0 })],
  ])('refuses the access token on %s as ZALO_TOKEN_INVALID', async (_name, body) => {
    reply(body);
    await expect(port().resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
  });

  it.each([
    ['a Zalo error code', JSON.stringify({ error: -1401, message: 'code expired' })],
    ['an empty number', JSON.stringify({ data: { number: '' }, error: 0 })],
    ['no data', JSON.stringify({ error: 0 })],
    ['data as an array', JSON.stringify({ data: [], error: 0 })],
    ['a numeric number', JSON.stringify({ data: { number: 84912345678 }, error: 0 })],
    ['a foreign number', JSON.stringify({ data: { number: '14155550123' }, error: 0 })],
    ['a landline', JSON.stringify({ data: { number: '842412345678' }, error: 0 })],
  ])('refuses the phone token on %s as ZALO_TOKEN_INVALID', async (_name, body) => {
    reply(body);
    await expect(port().resolvePhone({ accessToken: 'tok', phoneToken: 'ph' })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
  });

  it.each([
    ['a 500', '{}', 500],
    ['a 502', 'bad gateway', 502],
    ['a 429', '{}', 429],
    ['a 404', '{}', 404],
    ['a 421', JSON.stringify({ error: -124 }), 421],
    ['a 401 with text', 'denied', 401],
    ['a 401 with a non-numeric error', JSON.stringify({ error: 'x' }), 401],
    ['a 401 with a zero error', JSON.stringify({ error: 0 }), 401],
    ['broken JSON', '{"id":', 200],
    ['a JSON array', '[]', 200],
    ['plain text', 'ok', 200],
    ['a non-numeric error field', JSON.stringify({ error: 'x' }), 200],
  ])('treats %s as ZALO_UNAVAILABLE and does not retry', async (_name, body, status) => {
    reply(body, status);
    await expect(port().resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
    expect(seen).toHaveLength(1);
    seen = [];
    await expect(port().resolvePhone({ accessToken: 'tok', phoneToken: 'ph' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
    expect(seen).toHaveLength(1);
  });

  it('refuses the access token on a 401 carrying a Zalo error code, once', async () => {
    reply(JSON.stringify({ error: -124, message: 'Access token is invalid' }), 401);
    await expect(port().resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
    expect(seen).toHaveLength(1);
    seen = [];
    await expect(port().resolvePhone({ accessToken: 'tok', phoneToken: 'ph' })).rejects.toMatchObject({ code: 'ZALO_TOKEN_INVALID' });
    expect(seen).toHaveLength(1);
  });

  it('sends the one-time phone token exactly once even when the answer is a 421', async () => {
    reply('{}', 421);
    await expect(port().resolvePhone({ accessToken: 'tok', phoneToken: 'ph' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toHaveLength(1);
  });

  it('does not expose the app secret when the adapter is serialized', () => {
    expect(JSON.stringify(port())).not.toContain('app-secret');
    expect(Object.values(port() as unknown as Record<string, unknown>)).not.toContain('app-secret');
  });

  it('gives up on a slow answer after the timeout', async () => {
    handler = () => undefined;
    const started = Date.now();
    await expect(port(200).resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('refuses an answer larger than the limit', async () => {
    reply(JSON.stringify({ id: '1', error: 0, pad: 'x'.repeat(20000) }));
    await expect(port().resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
  });

  it('does not follow a redirect', async () => {
    handler = (_request, response) => {
      response.writeHead(302, { location: `${origin}/elsewhere` });
      response.end();
    };
    await expect(port().resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
    expect(seen).toHaveLength(1);
  });

  it('reports ZALO_UNAVAILABLE when nothing is listening', async () => {
    const dead = new ZaloGraphIdentityPort('s', { origin: 'http://127.0.0.1:1' });
    await expect(dead.resolveId({ accessToken: 'tok' })).rejects.toMatchObject({ code: 'ZALO_UNAVAILABLE' });
  });
});
