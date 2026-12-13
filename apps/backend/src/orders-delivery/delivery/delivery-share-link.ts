import { randomBytes } from 'node:crypto';

export function issueShareToken(): string {
  return randomBytes(16).toString('base64url');
}

export function trackingUrlFor(baseUrl: string | undefined, token: string): string {
  const origin = baseUrl ? baseUrl.replace(/\/+$/, '') : '';
  return `${origin}/t/${token}`;
}

export function isPublicTrackingPath(url: string): boolean {
  return url.startsWith('/t/') || url.startsWith('/track/') || url.startsWith('/public/tracking/');
}
