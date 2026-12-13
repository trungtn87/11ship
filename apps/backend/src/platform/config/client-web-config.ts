
export const CLIENT_AUTH_WEB_ENABLED_ENV = 'CLIENT_AUTH_WEB_ENABLED';
export const CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV = 'CLIENT_AUTH_WEB_ALLOWED_ORIGINS';

export interface ClientWebConfig {
  readonly allowedOrigins: readonly string[];
}

export type ClientWebConfigResult =
  | { readonly ok: true; readonly config: ClientWebConfig | undefined }
  | { readonly ok: false; readonly invalid: readonly string[] };

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const ORIGIN_SHAPE = /^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i;

export function parseClientWeb(env: Readonly<Record<string, string | undefined>>): ClientWebConfigResult {
  const raw = env[CLIENT_AUTH_WEB_ENABLED_ENV];
  if (raw === undefined || raw === 'false') {
    return { ok: true, config: undefined };
  }
  if (raw !== 'true') {
    return { ok: false, invalid: [CLIENT_AUTH_WEB_ENABLED_ENV] };
  }
  const origins = parseAllowedOrigins(env[CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV]);
  if (origins === undefined) {
    return { ok: false, invalid: [CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV] };
  }
  return { ok: true, config: { allowedOrigins: origins } };
}

export function parseAllowedOrigins(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const origin = normalizeWebOrigin(part.trim());
    if (origin === undefined) {
      return undefined;
    }
    if (!origins.includes(origin)) {
      origins.push(origin);
    }
  }
  return origins;
}

export function normalizeWebOrigin(value: string): string | undefined {
  if (!ORIGIN_SHAPE.test(value)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol === 'https:') {
    return url.origin;
  }
  if (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname)) {
    return url.origin;
  }
  return undefined;
}
