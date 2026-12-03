// Web client switch (Owner exception to docs/current/M01-production-profile-20261014.md, PR "web client auth"). OFF by default.
// When on, the WEB platform gets the SAME password + OTP + Bearer-session contract as IOS, and a browser may call the client
// routes from the exact origins listed here (CORS). Nothing about it is a fixture, an accept-all or a tested-only mode.
//
//   CLIENT_AUTH_WEB_ENABLED          true | false (default false). Any other value stops startup naming only this variable.
//   CLIENT_AUTH_WEB_ALLOWED_ORIGINS  comma-separated origins, required when the switch is true. Each one is exactly
//                                    scheme://host[:port], scheme https, or http ONLY for a loopback host (localhost,
//                                    127.0.0.1, [::1]). No '*', no path, query, fragment or user information. Duplicates are
//                                    dropped. Missing, empty or any bad entry stops startup naming only this variable.
//
// When the switch is off, the origins variable is not read at all (a stale value cannot widen anything).
// Only the NAMES of invalid variables are ever reported, never a value.

export const CLIENT_AUTH_WEB_ENABLED_ENV = 'CLIENT_AUTH_WEB_ENABLED';
export const CLIENT_AUTH_WEB_ALLOWED_ORIGINS_ENV = 'CLIENT_AUTH_WEB_ALLOWED_ORIGINS';

export interface ClientWebConfig {
  /** Normalized origins (URL.origin): lowercase scheme and host, no default port, no trailing slash. */
  readonly allowedOrigins: readonly string[];
}

export type ClientWebConfigResult =
  | { readonly ok: true; readonly config: ClientWebConfig | undefined }
  | { readonly ok: false; readonly invalid: readonly string[] };

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

// Shape before URL parsing: scheme, then exactly one host (a DNS-style name or a bracketed IPv6 literal) with an optional
// port, and nothing else: no path, user information, query, fragment, wildcard, comma, backslash or whitespace. URL() would
// silently repair some of those, so they are refused here instead.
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

/** undefined when the list is absent, empty, or contains anything that is not an allowed origin. */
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

/** The normalized origin of one allowed value, or undefined. https anywhere; http only for a loopback host. */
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
