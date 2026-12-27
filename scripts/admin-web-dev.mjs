#!/usr/bin/env node
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME_PATH, readBuildIdentity, RuntimeStartError } from './client-web-dev.mjs';
import { defaultTlsPaths, inspectTlsFiles } from './lib/local-tls.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; " +
    "worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cache-control': 'no-store',
};

const APP_ROUTES = /^\/(?:activate|reset|invitations(?:\/.*)?|accounts(?:\/.*)?|catalog\/(?:categories|moderation)|system\/settings|system\/config|system\/zones(?:\/[0-9a-fA-F-]{36})?|system\/audit|system\/backups|overview|reports|system\/parameters\/(?:shipper-wallet|wallet-fees)|system\/shipping-fee-policy|system-ops(?:\/(?:incidents(?:\/(?:SC-\d{1,9}|[0-9a-fA-F-]{36}))?|gateway|logs|releases|config|vps))?|operations\/(?:shippers(?:\/.*)?|orders|shops(?:\/[0-9a-fA-F-]{36})?|deliveries|notifications|compliance)|system\/parameters\/wallet|finance(?:\/(?:wallets|transactions|reconciliation|einvoices(?:\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})?|bank-accounts|shop-bank-accounts|(?:topups|withdrawals|shop-withdrawals)(?:\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})?))?)$/;

const API_PREFIXES = ['/v1/admin-auth/', '/v1/admin-activation/', '/v1/admin/', '/v1/menu-images/'];

const RECOVERY_ROUTES = new Map([
  ['/v1/admin-recovery/config', 'GET'],
  ['/v1/admin-recovery/reset-test', 'POST'],
  ['/v1/admin-recovery/otp', 'POST'],
  ['/v1/admin-recovery/reset', 'POST'],
]);
const RECOVERY_VERIFY = /^\/v1\/admin-recovery\/otp\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/verify$/;
const recoveryMethod = (pathname) => (RECOVERY_VERIFY.test(pathname) ? 'POST' : RECOVERY_ROUTES.get(pathname));
const PUBLIC_FORWARDED_HEADERS = new Set(['accept', 'content-type', 'content-length', 'idempotency-key']);
const MAX_RECOVERY_REQUEST_BYTES = 8192;

const DROPPED_REQUEST_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'host',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
]);
const DROPPED_RESPONSE_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'trailer']);

export const UPSTREAM_TIMEOUT_MS = 15_000;

export function createAdminWebServer({ distDir, backendUrl, key, cert, upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS, identity }) {
  const backend = new URL(backendUrl);
  if (backend.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(backend.hostname)) {
    throw new Error('the backend must be a loopback http URL (this front is for local use only)');
  }
  const distRoot = realpathSync(distDir);

  return https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (request, response) => {
    const url = new URL(request.url ?? '/', 'https://front.invalid');
    if (identity !== undefined && url.pathname === RUNTIME_PATH) {
      if (request.method !== 'GET') {
        response.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET', 'content-type': 'text/plain; charset=utf-8' });
        response.end();
        return;
      }
      response.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ data: identity }));
      return;
    }
    if (recoveryMethod(url.pathname) !== undefined) {
      const method = recoveryMethod(url.pathname);
      const refuse = (status, code) => {
        request.resume();
        response.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: { code, message: 'Not available', request_id: '', details: {} } }));
      };
      const origin = request.headers.origin;
      const declared = Number(request.headers['content-length'] ?? 0);
      if (request.method !== method) {
        refuse(405, 'METHOD_NOT_ALLOWED');
      } else if ((request.url ?? '') !== url.pathname) {
        refuse(404, 'NOT_FOUND');
      } else if ((method === 'POST' ? origin !== `https://${request.headers.host}` : origin !== undefined && origin !== `https://${request.headers.host}`) || (request.headers['sec-fetch-site'] !== undefined && request.headers['sec-fetch-site'] !== 'same-origin')) {
        refuse(403, 'ORIGIN_NOT_ALLOWED');
      } else if (!Number.isFinite(declared) || declared > MAX_RECOVERY_REQUEST_BYTES || request.headers['transfer-encoding'] !== undefined || (method === 'GET' && declared !== 0)) {
        refuse(method === 'GET' || !Number.isFinite(declared) ? 400 : 413, 'BAD_REQUEST');
      } else {
        forward(request, response, backend, upstreamTimeoutMs, PUBLIC_FORWARDED_HEADERS);
      }
      return;
    }
    if (API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
      forward(request, response, backend, upstreamTimeoutMs);
      return;
    }
    serveStatic(url.pathname, request, response, distRoot);
  });
}

function forward(request, response, backend, timeoutMs, onlyHeaders) {
  const headers = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (!DROPPED_REQUEST_HEADERS.has(name) && value !== undefined && (onlyHeaders === undefined || onlyHeaders.has(name))) {
      headers[name] = value;
    }
  }
  headers.host = backend.host;
  let finished = false;
  let timer;
  const finish = () => {
    finished = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const answerError = (status, code) => {
    if (!response.headersSent) {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ error: { code, message: 'Service unavailable', request_id: '', details: {} } }));
    } else {
      response.destroy();
    }
  };
  const upstream = http.request(
    { hostname: backend.hostname.replace(/^\[|\]$/g, ''), port: backend.port || 80, method: request.method, path: request.url, headers },
    (answer) => {
      const out = {};
      for (const [name, value] of Object.entries(answer.headers)) {
        if (!DROPPED_RESPONSE_HEADERS.has(name) && value !== undefined) {
          out[name] = value;
        }
      }
      response.writeHead(answer.statusCode ?? 502, out);
      answer.on('end', finish);
      answer.on('error', () => {
        finish();
        response.destroy();
      });
      answer.pipe(response);
    },
  );
  timer = setTimeout(() => {
    timer = undefined;
    if (!finished) {
      finished = true;
      upstream.destroy(new Error('upstream timeout'));
      answerError(504, 'SERVICE_UNAVAILABLE');
    }
  }, timeoutMs);
  upstream.on('error', () => {
    if (finished) {
      return;
    }
    finish();
    answerError(503, 'SERVICE_UNAVAILABLE');
  });
  response.on('close', () => {
    if (!response.writableFinished) {
      upstream.destroy();
    }
    finish();
  });
  request.pipe(upstream);
}

function serveStatic(pathname, request, response, distRoot) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET, HEAD' });
    response.end();
    return;
  }
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    relative = '';
  }
  if (relative === '/' || relative === '') {
    relative = '/index.html';
  }
  if (relative === '/build-manifest.json') {
    response.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  if (/^\/dieu-hanh(?:\/(?:van-hanh|tai-chinh|marketing|du-an)?)?\/?$/.test(relative)) relative = '/executive.html';
  if (/^\/business(?:\/(?:overview|finance|orders|chat|notifications|ops|project|reset)?)?\/?$/.test(relative)) relative = '/business.html';
  const candidate = normalize(join(distRoot, relative));
  let file;
  try {
    file = realpathSync(candidate);
  } catch {
    file = undefined;
  }
  if ((file === undefined || !statSync(file).isFile()) && APP_ROUTES.test(relative)) {
    try {
      file = realpathSync(join(distRoot, 'index.html'));
    } catch {
      file = undefined;
    }
  }
  if (file === undefined || (file !== distRoot && !file.startsWith(distRoot + sep)) || !statSync(file).isFile()) {
    response.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  response.writeHead(200, { ...SECURITY_HEADERS, 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(file).pipe(response);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const stop = (code, errorCode, message) => {
    console.error(`Web Admin: ${errorCode}: ${message}`);
    process.exit(code);
  };
  const tls = defaultTlsPaths(root);
  const inspected = inspectTlsFiles(tls);
  if (!inspected.ok) {
    stop(3, inspected.code, `${inspected.message}. Run "npm run admin-web:cert" or set ADMIN_WEB_TLS_CERT/ADMIN_WEB_TLS_KEY (for example mkcert files); see ops/runbooks/local-https-runtime.md`);
  }
  const distDir = process.env.ADMIN_WEB_DIST ?? join(root, 'apps', 'admin-web', 'dist');
  if (!existsSync(join(distDir, 'index.html'))) {
    stop(4, 'ARTIFACT_MISSING', 'apps/admin-web/dist is missing. Run "npm run build:admin-web" first.');
  }
  const host = process.env.ADMIN_WEB_HOST ?? 'localhost';
  const port = Number(process.env.ADMIN_WEB_PORT ?? '8443');
  const backendUrl = process.env.ADMIN_WEB_BACKEND ?? 'http://127.0.0.1:3000';
  const upstreamTimeoutMs = Number(process.env.ADMIN_WEB_UPSTREAM_TIMEOUT_MS ?? String(UPSTREAM_TIMEOUT_MS));
  if (!Number.isSafeInteger(upstreamTimeoutMs) || upstreamTimeoutMs < 100) {
    stop(2, 'CONFIG_INVALID', 'ADMIN_WEB_UPSTREAM_TIMEOUT_MS must be an integer number of milliseconds >= 100.');
  }
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    stop(2, 'CONFIG_INVALID', 'ADMIN_WEB_PORT must be a port number.');
  }
  let server;
  try {
    const identity = readBuildIdentity(realpathSync(distDir), 'admin-web');
    server = createAdminWebServer({ distDir, backendUrl, key: readFileSync(tls.key), cert: readFileSync(tls.cert), upstreamTimeoutMs, identity });
    server.identity = identity;
  } catch (error) {
    if (error instanceof RuntimeStartError) {
      stop(error.code.startsWith('ARTIFACT') ? 4 : 2, error.code, `${error.message} (npm run build:admin-web)`);
    }
    throw error;
  }
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
      stop(5, 'PORT_IN_USE', `port ${String(port)} is held by another process or not allowed`);
    }
    stop(1, 'SERVER_ERROR', String(error.code ?? 'unknown'));
  });
  server.listen(port, host === 'localhost' ? '127.0.0.1' : host, () => {
    const actual = server.address().port;
    const origin = `https://${host}${actual === 443 ? '' : `:${String(actual)}`}`;
    console.log(`admin web: ${origin}  ->  backend ${backendUrl} (${API_PREFIXES.join(' ')})`);
    console.log(`backend must have ADMIN_AUTH_ALLOWED_ORIGINS=["${origin}"] and ADMIN_AUTH_TRUSTED_PROXY_IPS=[]`);
    console.log(JSON.stringify({ event: 'listening', app: 'admin-web', origin, port: actual, ...server.identity }));
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
