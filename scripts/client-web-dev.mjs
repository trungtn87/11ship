#!/usr/bin/env node
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactFingerprint } from './lib/artifact-fingerprint.mjs';
import { defaultTlsPaths, inspectTlsFiles } from './lib/local-tls.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const CLIENT_RUNTIMES = {
  'food-web': { runtimeAppId: 'FOOD_WEB', port: 8444, name: '11Food' },
  'ship-web': { runtimeAppId: 'SHIP_WEB', port: 8445, name: '11Ship' },
  'admin-web': { runtimeAppId: 'ADMIN_WEB', port: 8443, name: 'Web Admin', serve: false },
};
export const RUNTIME_PATH = '/__11ship/runtime';
export const HEALTH_ROUTES = new Map([
  ['/v1/health/live', { status: 'ok', accepted: [200] }],
  ['/v1/health/ready', { status: 'ready', accepted: [200, 503] }],
]);
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
export const CLIENT_AUTH_ROUTES = [
  { id: 'otp-request', match: (path) => path === '/v1/auth/phone-verifications', keyed: false },
  { id: 'otp-verify', match: (path) => new RegExp(`^/v1/auth/phone-verifications/${UUID}/verify$`).test(path), keyed: false },
  { id: 'register', match: (path) => path === '/v1/client-auth/register', keyed: true },
  { id: 'config', match: (path) => path === '/v1/client-auth/config', keyed: false, method: 'GET' },
  { id: 'recovery-config', match: (path) => path === '/v1/account-recovery/config', keyed: false, method: 'GET' },
  { id: 'recovery-reset', match: (path) => path === '/v1/account-recovery/reset-test', keyed: true },
  { id: 'login', match: (path) => path === '/v1/client-auth/login', keyed: true },
  { id: 'me', match: (path) => path === '/v1/client-auth/me', keyed: false, method: 'GET', bearer: true },
  { id: 'logout', match: (path) => path === '/v1/client-auth/logout', keyed: false, bearer: true, noContent: true },
  { id: 'profile-read', match: (path) => path === '/v1/customer/me/profile', keyed: false, method: 'GET', bearer: true },
  { id: 'profile-save', match: (path) => path === '/v1/customer/me/profile', keyed: true, method: 'PUT', bearer: true },
  { id: 'context', match: (path) => path === '/v1/client-auth/context', keyed: true, bearer: true },
  { id: 'shop-profile-read', match: (path) => path === '/v1/onboarding/shop/profile', keyed: false, method: 'GET', bearer: true, apps: ['food-web'] },
  { id: 'shop-profile-save', match: (path) => path === '/v1/onboarding/shop/profile', keyed: true, method: 'PUT', bearer: true, apps: ['food-web'] },
  { id: 'shop-complete', match: (path) => path === '/v1/onboarding/shop/complete', keyed: true, bearer: true, apps: ['food-web'] },
  { id: 'shop-service-areas', match: (path) => path === '/v1/onboarding/shop/service-areas', keyed: false, method: 'GET', bearer: true, apps: ['food-web'] },
  { id: 'driver-submit', match: (path) => path === '/v1/onboarding/driver', keyed: true, bearer: true, apps: ['ship-web'] },
  { id: 'driver-read', match: (path) => path === '/v1/driver/me', keyed: false, method: 'GET', bearer: true, apps: ['ship-web'] },
];
export const FOOD_AUTH_ROUTES = CLIENT_AUTH_ROUTES;
export const MAX_AUTH_REQUEST_BYTES = 8192;
export const MAX_AUTH_RESPONSE_BYTES = 16_384;
export const AUTH_UPSTREAM_TIMEOUT_MS = 12_000;
export const UPSTREAM_TIMEOUT_MS = 4000;
const MAX_UPSTREAM_BYTES = 4096;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cache-control': 'no-store',
};

export class RuntimeStartError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function readBuildIdentity(distDir, app) {
  const runtime = CLIENT_RUNTIMES[app];
  if (runtime === undefined) {
    throw new RuntimeStartError('APP_UNKNOWN', `unknown app: ${String(app)}`);
  }
  const manifestPath = join(distDir, 'build-manifest.json');
  if (!existsSync(manifestPath)) {
    throw new RuntimeStartError('ARTIFACT_MISSING', 'the build has no build-manifest.json (run the build first)');
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new RuntimeStartError('ARTIFACT_INVALID', 'build-manifest.json is not valid JSON');
  }
  const fingerprint = manifest?.build_fingerprint;
  const valid =
    typeof manifest === 'object' && manifest !== null &&
    manifest.app_id === app && manifest.mode === 'live' &&
    typeof manifest.source_sha === 'string' && /^[0-9a-f]{40}$/.test(manifest.source_sha) &&
    typeof fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fingerprint) &&
    typeof manifest.design_version === 'string' && /^[0-9A-Za-z._-]{1,32}$/.test(manifest.design_version);
  if (!valid) {
    throw new RuntimeStartError('ARTIFACT_INVALID', `build-manifest.json is not a live build of ${app} (app, mode, source commit, fingerprint or design version)`);
  }
  if (artifactFingerprint(distDir) !== fingerprint) {
    throw new RuntimeStartError('ARTIFACT_CHANGED', 'the files of the build no longer match its manifest (build again)');
  }
  return {
    app_id: runtime.runtimeAppId,
    source_sha: manifest.source_sha,
    build_fingerprint: fingerprint,
    design_version: manifest.design_version,
    environment: 'development',
  };
}

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function sendJson(response, status, body, extra = {}) {
  response.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', ...extra });
  response.end(JSON.stringify(body));
}

function sendError(response, status, code, extra = {}) {
  sendJson(response, status, { error: { code, message: status === 404 ? 'Not found' : 'Service unavailable', request_id: '', details: {} } }, extra);
}

export function createClientWebServer({ app, distDir, backendUrl, key, cert, upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS, authTimeoutMs = AUTH_UPSTREAM_TIMEOUT_MS }) {
  const backend = new URL(backendUrl);
  if (backend.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(backend.hostname)) {
    throw new RuntimeStartError('BACKEND_NOT_LOOPBACK', 'the backend must be a loopback http URL (this front is for local use only)');
  }
  const distRoot = realpathSync(distDir);
  const identity = readBuildIdentity(distRoot, app);

  const server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (request, response) => {
    if (!LOOPBACK_ADDRESSES.has(request.socket.remoteAddress ?? '')) {
      response.writeHead(403, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }
    const port = String(server.address()?.port ?? '');
    if (!['localhost', '127.0.0.1', '[::1]'].some((name) => request.headers.host === `${name}:${port}`)) {
      response.writeHead(421, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      response.end('Misdirected request');
      return;
    }
    const url = new URL(request.url ?? '/', 'https://front.invalid');
    const route = HEALTH_ROUTES.get(url.pathname);
    if (url.pathname === RUNTIME_PATH || route !== undefined) {
      if (request.method !== 'GET') {
        response.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET', 'content-type': 'text/plain; charset=utf-8' });
        response.end();
        return;
      }
      if (url.search !== '' || (request.url ?? '') !== url.pathname) {
        sendError(response, 404, 'NOT_FOUND');
        return;
      }
      if (route === undefined) {
        sendJson(response, 200, { data: identity });
        return;
      }
      forwardHealth(request, response, backend, url.pathname, route, upstreamTimeoutMs);
      return;
    }
    const pathRoutes = app === 'food-web' || app === 'ship-web' ? CLIENT_AUTH_ROUTES.filter((candidate) => candidate.match(url.pathname) && (candidate.apps === undefined || candidate.apps.includes(app))) : [];
    const authRoute = pathRoutes.find((candidate) => (candidate.method ?? 'POST') === request.method) ?? pathRoutes[0];
    if (authRoute !== undefined) {
      const allowed = authRoute.method ?? 'POST';
      if (request.method !== allowed) {
        response.writeHead(405, { ...SECURITY_HEADERS, allow: [...new Set(pathRoutes.map((candidate) => candidate.method ?? 'POST'))].join(', '), 'content-type': 'text/plain; charset=utf-8' });
        response.end();
        return;
      }
      if (url.search !== '' || (request.url ?? '') !== url.pathname) {
        sendError(response, 404, 'NOT_FOUND');
        return;
      }
      if (authRoute.id === 'config' || authRoute.id === 'recovery-config') {
        forwardConfig(request, response, backend, url.pathname, upstreamTimeoutMs, authRoute.id === 'config' ? { key: 'registration_verification', modes: CONFIG_MODES } : { key: 'mode', modes: RECOVERY_MODES });
        return;
      }
      forwardAuth(request, response, backend, url.pathname, authRoute, authTimeoutMs);
      return;
    }
    if (url.pathname === '/v1' || url.pathname.startsWith('/v1/') || url.pathname.startsWith('/__11ship')) {
      sendError(response, 404, 'NOT_FOUND');
      return;
    }
    serveStatic(url.pathname, request, response, distRoot);
  });
  server.identity = identity;
  return server;
}

function forwardHealth(request, response, backend, path, route, timeoutMs) {
  let finished = false;
  let timer;
  const finish = () => {
    finished = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const noStore = { 'cache-control': 'no-store' };
  const fail = (status, code) => {
    if (finished) {
      return;
    }
    finish();
    upstream.destroy();
    if (!response.headersSent) {
      sendError(response, status, code, noStore);
    } else {
      response.destroy();
    }
  };
  const upstream = http.request(
    { hostname: backend.hostname.replace(/^\[|\]$/g, ''), port: backend.port || 80, method: 'GET', path, headers: { accept: 'application/json', host: backend.host, connection: 'close' } },
    (answer) => {
      const type = String(answer.headers['content-type'] ?? '');
      if (!route.accepted.includes(answer.statusCode ?? 0) || !/^application\/json\b/i.test(type)) {
        answer.resume();
        fail(502, 'BAD_GATEWAY');
        return;
      }
      const chunks = [];
      let size = 0;
      answer.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_UPSTREAM_BYTES) {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        chunks.push(chunk);
      });
      answer.on('error', () => fail(502, 'BAD_GATEWAY'));
      answer.on('end', () => {
        if (finished) {
          return;
        }
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
        const exact =
          isObject && Object.keys(parsed).length === 1 && typeof parsed.data === 'object' && parsed.data !== null &&
          Object.keys(parsed.data).length === 1 && parsed.data.status === route.status;
        if ((answer.statusCode === 200 && !exact) || !isObject) {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        finish();
        if (answer.statusCode === 200) {
          sendJson(response, 200, parsed, noStore);
        } else {
          sendError(response, 503, 'SERVICE_UNAVAILABLE', noStore);
        }
      });
    },
  );
  timer = setTimeout(() => {
    timer = undefined;
    fail(504, 'GATEWAY_TIMEOUT');
  }, timeoutMs);
  upstream.on('error', () => fail(502, 'BAD_GATEWAY'));
  response.on('close', () => {
    if (!response.writableFinished) {
      finish();
      upstream.destroy();
    }
  });
  upstream.end();
}

const CONFIG_MODES = new Set(['REQUIRED', 'DISABLED_TEST']);
const RECOVERY_MODES = new Set(['UNAVAILABLE', 'DISABLED_TEST']);
const MAX_CONFIG_BYTES = 1024;

function forwardConfig(request, response, backend, path, timeoutMs, shape) {
  const origin = request.headers.origin;
  const site = request.headers['sec-fetch-site'];
  if ((typeof origin === 'string' && origin !== `https://${request.headers.host}`) || (typeof site === 'string' && site !== 'same-origin')) {
    request.resume();
    sendError(response, 403, 'ORIGIN_NOT_ALLOWED', { 'cache-control': 'no-store' });
    return;
  }
  const declared = request.headers['content-length'];
  if ((declared !== undefined && declared !== '0') || request.headers['transfer-encoding'] !== undefined) {
    request.resume();
    sendError(response, 400, 'BAD_REQUEST', { 'cache-control': 'no-store' });
    return;
  }
  let finished = false;
  let timer;
  const finish = () => {
    finished = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const noStore = { 'cache-control': 'no-store' };
  const fail = (status, code) => {
    if (finished) {
      return;
    }
    finish();
    upstream.destroy();
    if (!response.headersSent) {
      sendError(response, status, code, noStore);
    } else {
      response.destroy();
    }
  };
  const upstream = http.request(
    { hostname: backend.hostname.replace(/^\[|\]$/g, ''), port: backend.port || 80, method: 'GET', path, headers: { accept: 'application/json', host: backend.host, connection: 'close' } },
    (answer) => {
      if (answer.statusCode !== 200 || !/^application\/json\b/i.test(String(answer.headers['content-type'] ?? ''))) {
        answer.resume();
        fail(502, 'BAD_GATEWAY');
        return;
      }
      const chunks = [];
      let size = 0;
      answer.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_CONFIG_BYTES) {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        chunks.push(chunk);
      });
      answer.on('error', () => fail(502, 'BAD_GATEWAY'));
      answer.on('end', () => {
        if (finished) {
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        const exact =
          typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length === 1 &&
          typeof parsed.data === 'object' && parsed.data !== null && !Array.isArray(parsed.data) && Object.keys(parsed.data).length === 1 &&
          shape.modes.has(parsed.data[shape.key]);
        if (!exact) {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        finish();
        sendJson(response, 200, { data: { [shape.key]: parsed.data[shape.key] } }, noStore);
      });
    },
  );
  timer = setTimeout(() => {
    timer = undefined;
    fail(504, 'GATEWAY_TIMEOUT');
  }, timeoutMs);
  upstream.on('error', () => fail(502, 'BAD_GATEWAY'));
  response.on('close', () => {
    if (!response.writableFinished) {
      finish();
      upstream.destroy();
    }
  });
  upstream.end();
}

const JSON_CONTENT_TYPE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const BEARER = /^Bearer [A-Za-z0-9._~+/=-]{16,512}$/;
const RETRY_AFTER = /^(?:[0-9]{1,6}|[A-Za-z]{3}, [0-9]{2} [A-Za-z]{3} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT)$/;

function forwardAuth(request, response, backend, path, route, timeoutMs) {
  let finished = false;
  let timer;
  let upstream;
  const finish = () => {
    finished = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const fail = (status, code) => {
    if (finished) {
      return;
    }
    finish();
    upstream?.destroy();
    if (!response.headersSent) {
      sendError(response, status, code, { 'cache-control': 'no-store' });
    } else {
      response.destroy();
    }
  };
  const header = (name) => {
    const value = request.headers[name];
    return typeof value === 'string' ? value : undefined;
  };
  const method = route.method ?? 'POST';
  const hasBody = method !== 'GET';
  const origin = header('origin');
  if ((hasBody ? origin !== `https://${request.headers.host}` : origin !== undefined && origin !== `https://${request.headers.host}`) || (header('sec-fetch-site') !== undefined && header('sec-fetch-site') !== 'same-origin')) {
    request.resume();
    sendError(response, 403, 'ORIGIN_NOT_ALLOWED', { 'cache-control': 'no-store' });
    return;
  }
  if (hasBody && !JSON_CONTENT_TYPE.test(header('content-type') ?? '')) {
    request.resume();
    sendError(response, 415, 'UNSUPPORTED_MEDIA_TYPE', { 'cache-control': 'no-store' });
    return;
  }
  if (!hasBody) {
    const declaredLength = request.headers['content-length'];
    if ((declaredLength !== undefined && declaredLength !== '0') || request.headers['transfer-encoding'] !== undefined) {
      request.resume();
      sendError(response, 400, 'BAD_REQUEST', { 'cache-control': 'no-store' });
      return;
    }
  }
  let bearer;
  if (route.bearer === true) {
    bearer = header('authorization');
    if (bearer === undefined || !BEARER.test(bearer)) {
      request.resume();
      sendError(response, 401, 'SESSION_INVALID', { 'cache-control': 'no-store' });
      return;
    }
  }
  let key;
  if (route.keyed) {
    key = header('idempotency-key');
    if (key === undefined || !IDEMPOTENCY_KEY.test(key)) {
      request.resume();
      sendError(response, 400, key === undefined ? 'IDEMPOTENCY_KEY_REQUIRED' : 'INVALID_IDEMPOTENCY_KEY', { 'cache-control': 'no-store' });
      return;
    }
  }
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_AUTH_REQUEST_BYTES) {
    request.resume();
    sendError(response, 413, 'PAYLOAD_TOO_LARGE', { 'cache-control': 'no-store' });
    return;
  }
  timer = setTimeout(() => {
    timer = undefined;
    fail(504, 'GATEWAY_TIMEOUT');
  }, timeoutMs);
  response.on('close', () => {
    if (!response.writableFinished) {
      finish();
      upstream?.destroy();
    }
  });
  const chunks = [];
  let size = 0;
  request.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_AUTH_REQUEST_BYTES) {
      request.removeAllListeners('data');
      request.resume();
      fail(413, 'PAYLOAD_TOO_LARGE');
      return;
    }
    chunks.push(chunk);
  });
  request.on('error', () => fail(400, 'BAD_REQUEST'));
  request.on('end', () => {
    if (finished) {
      return;
    }
    const body = Buffer.concat(chunks);
    if (hasBody ? body.length === 0 : body.length !== 0) {
      fail(400, 'BAD_REQUEST');
      return;
    }
    const headers = { accept: 'application/json', host: backend.host, connection: 'close' };
    if (hasBody) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(body.length);
    }
    if (key !== undefined) {
      headers['idempotency-key'] = key;
    }
    if (bearer !== undefined) {
      headers.authorization = bearer;
    }
    upstream = http.request({ hostname: backend.hostname.replace(/^\[|\]$/g, ''), port: backend.port || 80, method, path, headers }, (answer) => {
      const status = answer.statusCode ?? 0;
      if (route.noContent === true && status === 204) {
        answer.resume();
        finish();
        response.writeHead(204, SECURITY_HEADERS);
        response.end();
        return;
      }
      if (status < 200 || (status >= 300 && status < 400) || status > 599 || !/^application\/json\b/i.test(String(answer.headers['content-type'] ?? ''))) {
        answer.resume();
        fail(502, 'BAD_GATEWAY');
        return;
      }
      const parts = [];
      let received = 0;
      answer.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_AUTH_RESPONSE_BYTES) {
          fail(502, 'BAD_GATEWAY');
          return;
        }
        parts.push(chunk);
      });
      answer.on('error', () => fail(502, 'BAD_GATEWAY'));
      answer.on('end', () => {
        if (finished) {
          return;
        }
        finish();
        const retryAfter = answer.headers['retry-after'];
        response.writeHead(status, {
          ...SECURITY_HEADERS,
          'content-type': 'application/json; charset=utf-8',
          ...(typeof retryAfter === 'string' && RETRY_AFTER.test(retryAfter) ? { 'retry-after': retryAfter } : {}),
        });
        response.end(Buffer.concat(parts));
      });
    });
    upstream.on('error', () => fail(502, 'BAD_GATEWAY'));
    hasBody ? upstream.end(body) : upstream.end();
  });
}

function serveStatic(pathname, request, response, distRoot) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
    response.end();
    return;
  }
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    relative = '';
  }
  const refuse = () => {
    response.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  };
  if (relative === '' || relative.includes('\0') || relative.includes('\\')) {
    refuse();
    return;
  }
  const isAppRoute = !extname(relative) || relative.endsWith('/');
  const wanted = relative === '/' || isAppRoute ? '/index.html' : relative;
  let file;
  try {
    file = realpathSync(normalize(join(distRoot, wanted)));
  } catch {
    file = undefined;
  }
  if (file === undefined || (file !== distRoot && !file.startsWith(distRoot + sep)) || !statSync(file).isFile()) {
    refuse();
    return;
  }
  response.writeHead(200, { ...SECURITY_HEADERS, 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(file).pipe(response);
}

export function runClientWebDev(app, env = process.env) {
  const runtime = CLIENT_RUNTIMES[app];
  if (runtime === undefined || runtime.serve === false) {
    console.error(`usage: client-web-dev <${Object.keys(CLIENT_RUNTIMES).filter((name) => CLIENT_RUNTIMES[name].serve !== false).join('|')}>`);
    process.exit(2);
  }
  const stop = (code, errorCode, message) => {
    console.error(`${runtime.name}: ${errorCode}: ${message}`);
    process.exit(code);
  };
  const port = Number(env.CLIENT_WEB_PORT ?? String(runtime.port));
  const upstreamTimeoutMs = Number(env.CLIENT_WEB_UPSTREAM_TIMEOUT_MS ?? String(UPSTREAM_TIMEOUT_MS));
  if (!Number.isInteger(port) || port < 0 || port > 65_535 || !Number.isSafeInteger(upstreamTimeoutMs) || upstreamTimeoutMs < 100) {
    stop(2, 'CONFIG_INVALID', 'CLIENT_WEB_PORT must be a port number and CLIENT_WEB_UPSTREAM_TIMEOUT_MS an integer >= 100');
  }
  const tls = defaultTlsPaths(root, env);
  const inspected = inspectTlsFiles(tls);
  if (!inspected.ok) {
    stop(3, inspected.code, `${inspected.message}. Set up the local certificate once: see ops/runbooks/local-https-runtime.md`);
  }
  const distDir = env.CLIENT_WEB_DIST ?? join(root, 'apps', app, 'dist');
  let server;
  try {
    server = createClientWebServer({
      app,
      distDir,
      backendUrl: env.CLIENT_WEB_BACKEND ?? 'http://127.0.0.1:3000',
      key: readFileSync(tls.key),
      cert: readFileSync(tls.cert),
      upstreamTimeoutMs,
    });
  } catch (error) {
    if (error instanceof RuntimeStartError) {
      stop(error.code.startsWith('ARTIFACT') ? 4 : 2, error.code, error.message);
    }
    throw error;
  }
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
      stop(5, 'PORT_IN_USE', `port ${String(port)} is held by another process or not allowed`);
    }
    stop(1, 'SERVER_ERROR', String(error.code ?? 'unknown'));
  });
  server.listen(port, '127.0.0.1', () => {
    const actual = server.address().port;
    console.log(JSON.stringify({ event: 'listening', app, origin: `https://localhost:${String(actual)}`, port: actual, ...server.identity }));
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}
