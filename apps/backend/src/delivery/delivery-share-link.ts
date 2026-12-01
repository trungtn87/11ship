import { randomBytes } from 'node:crypto';

/**
 * Public share link helpers for the customer tracking link.
 * A new token is 16 random bytes (128 bits) in base64url: 22 characters. Only its sha256 is stored.
 * Tokens issued before the short link were 24 bytes (32 characters) and remain valid.
 */
export function issueShareToken(): string {
  return randomBytes(16).toString('base64url');
}

/** Relative link when there is no configured origin: /t/<token>. Otherwise {baseUrl}/t/<token>. */
export function trackingUrlFor(baseUrl: string | undefined, token: string): string {
  const origin = baseUrl ? baseUrl.replace(/\/+$/, '') : '';
  return `${origin}/t/${token}`;
}

/**
 * Request paths that belong to the public tracking pages. app.setup.ts rewrites them to the v1 controller prefix.
 * /t/ is the short share link, /track/ the legacy link, /public/tracking/ the legacy API alias.
 */
export function isPublicTrackingPath(url: string): boolean {
  return url.startsWith('/t/') || url.startsWith('/track/') || url.startsWith('/public/tracking/');
}
