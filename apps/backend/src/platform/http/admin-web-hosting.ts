import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ADMIN_WEB_STAGING_ENABLED_VARIABLE } from '../config/admin-web-hosting-config';
import { StartupConfigError } from '../config/startup-config-error';

const MIME: Readonly<Record<string, string>> = Object.freeze({
  '.webmanifest': 'application/manifest+json',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
});

const HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; " +
    "worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
});

const API_PREFIX = /^\/v1(?:\/|$)/i;

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

const SPA_ROUTES: readonly RegExp[] = Object.freeze([
  /^\/activate$/,
  /^\/reset$/,
  /^\/accounts\/(?:users|administrators|access)$/,
  new RegExp(`^/accounts/users/${UUID}$`),
  /^\/system\/(?:settings|settings\/order-timeouts|audit|backups|config|monitoring\/errors|parameters\/otp|parameters\/wallet-fees)$/,
  /^\/operations\/(?:reviews|complaints)$/,
  /^\/finance\/(?:shop-bank-accounts|shop-withdrawals)$/,
  new RegExp(`^/finance/shop-withdrawals/${UUID}$`),
  /^\/(?:reports|overview)$/,
  /^\/operations\/(?:orders|deliveries|notifications|compliance)$/,
  /^\/catalog\/(?:categories|moderation)$/,
  /^\/system\/zones$/,
  new RegExp(`^/system/zones/${UUID}$`),
  /^\/operations\/shops$/,
  new RegExp(`^/operations/shops/${UUID}$`),
  /^\/operations\/shippers$/,
  new RegExp(`^/operations/shippers/${UUID}$`),
  /^\/system\/parameters\/shipper-wallet$/,
  /^\/system\/shipping-fee-policy$/,
  /^\/invitations$/,
  /^\/invitations\/new$/,
  new RegExp(`^/invitations/${UUID}$`),
  new RegExp(`^/invitations/${UUID}/(?:reissue|revoke)$`),
  /^\/finance$/,
  /^\/finance\/(?:wallets|topups|withdrawals|transactions|reconciliation|bank-accounts|einvoices)$/,
  new RegExp(`^/finance/(?:topups|withdrawals|einvoices)/${UUID}$`),
  /^\/system\/parameters\/wallet$/,
  /^\/system-ops(?:\/(?:vps|incidents|gateway|logs|releases|config))?$/,
  new RegExp(`^/system-ops/incidents/(?:SC-\\d{1,9}|${UUID})$`, 'i'),
]);

export function publicAdminAsset(pathname: string): string | undefined {
  if (/^\/dieu-hanh(?:\/(?:van-hanh|tai-chinh|marketing|du-an)?)?\/?$/.test(pathname)) return 'executive.html';
  if (pathname === '/executive.css') return 'executive.css';
  if (pathname === '/executive.html') return 'executive.html';
  if (pathname === '/business.html') return 'business.html';
  if (/^\/business(?:\/(?:overview|finance|orders|chat|notifications|ops|project|reset)?)?\/?$/.test(pathname)) return 'business.html';
  if (['/business-sw.js','/business.webmanifest','/business.css'].includes(pathname)) return pathname.slice(1);
  if (pathname === '/' || pathname === '/index.html') {
    return 'index.html';
  }
  if (pathname === '/styles.css') {
    return 'styles.css';
  }
  if (/^\/js\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js$/.test(pathname)) {
    return pathname.slice(1);
  }
  if (/^\/fonts\/[A-Za-z0-9_-]+\.(?:woff2|txt)$/.test(pathname)) {
    return pathname.slice(1);
  }
  if (/^\/[A-Za-z0-9_-]+\.(?:png|svg)$/.test(pathname)) {
    return pathname.slice(1);
  }
  const route = pathname.replace(/\/+$/, '');
  if (SPA_ROUTES.some((pattern) => pattern.test(route))) {
    return 'index.html';
  }
  return undefined;
}

export interface AdminWebHostingOptions {
  readonly appEnv: string;
  readonly distDir?: string;
}

function pathOf(target: string | undefined): string | undefined {
  const raw = target ?? '/';
  const end = raw.search(/[?#]/);
  const path = end === -1 ? raw : raw.slice(0, end);
  return path.startsWith('/') && !path.startsWith('//') ? path : undefined;
}

export function installAdminWebHosting(app: INestApplication, options: AdminWebHostingOptions): void {
  const root = resolve(options.distDir ?? join(process.cwd(), 'apps', 'admin-web', 'dist'));
  if (!existsSync(join(root, 'index.html')) || !existsSync(join(root, 'js', 'dom', 'main.js'))) {
    throw new StartupConfigError([ADMIN_WEB_STAGING_ENABLED_VARIABLE]);
  }
  const canonicalRoot = realpathSync(root);

  app.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const pathname = pathOf(req.url);
    if (pathname === undefined) {
      res.writeHead(404, HEADERS).end();
      return;
    }
    if (API_PREFIX.test(pathname)) {
      next();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...HEADERS, allow: 'GET, HEAD' }).end();
      return;
    }
    const asset = publicAdminAsset(pathname);
    if (asset === undefined) {
      res.writeHead(404, HEADERS).end();
      return;
    }
    let filename: string;
    try {
      const file = realpathSync(join(canonicalRoot, asset));
      if (!file.startsWith(canonicalRoot + sep) || !statSync(file).isFile()) {
        throw new Error('not an asset');
      }
      filename = file;
    } catch {
      res.writeHead(404, HEADERS).end();
      return;
    }
    res.writeHead(200, { ...HEADERS, 'content-type': MIME[extname(filename)] ?? 'application/octet-stream' });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(filename)
      .on('error', () => res.destroy())
      .pipe(res);
  });
}
