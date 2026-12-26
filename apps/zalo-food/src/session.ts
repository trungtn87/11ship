import { OFFICIAL_PRIVACY_VERSION, OFFICIAL_TERMS_VERSION } from '../../client-shared/src/legal-official.js';
import type { Store } from './cart.js';

export const SESSION_KEY = 'zalo-food-session-v1';
export const DEVICE_KEY = 'zalo-food-device-v1';
export const SESSION_MARGIN_MS = 60_000;

export interface Session {
  readonly token: string;
  readonly expiresAtMs: number;
}

export interface LoginInput {
  readonly accessToken: string;
  readonly phoneToken: string;
  readonly deviceId: string;
  readonly fullName: string | undefined;
  readonly linkPassword?: string | undefined;
}

export function loadSession(store: Store, nowMs: number): Session | undefined {
  try {
    const raw = store.getItem(SESSION_KEY);
    if (raw === null) {
      return undefined;
    }
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value.token !== 'string' || value.token === '' || !Number.isSafeInteger(value.expiresAtMs)) {
      return undefined;
    }
    const expiresAtMs = value.expiresAtMs as number;
    return expiresAtMs - SESSION_MARGIN_MS > nowMs ? { token: value.token, expiresAtMs } : undefined;
  } catch {
    return undefined;
  }
}

export function saveSession(store: Store, session: Session): void {
  try {
    store.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    return;
  }
}

export function clearSession(store: Store): void {
  try {
    store.removeItem(SESSION_KEY);
  } catch {
    return;
  }
}

const DEVICE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export function deviceId(store: Store, random: () => string): string {
  try {
    const known = store.getItem(DEVICE_KEY);
    if (known !== null && DEVICE_PATTERN.test(known)) {
      return known;
    }
    const created = `zalo-${random().replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64);
    store.setItem(DEVICE_KEY, created);
    return created;
  } catch {
    return `zalo-${random().replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64);
  }
}

export function loginBody(input: LoginInput): Record<string, unknown> {
  const name = input.fullName?.trim();
  return {
    access_token: input.accessToken,
    phone_token: input.phoneToken,
    device_id: input.deviceId,
    consent: { terms_version: OFFICIAL_TERMS_VERSION, privacy_version: OFFICIAL_PRIVACY_VERSION },
    ...(name === undefined || name === '' ? {} : { full_name: name.slice(0, 80) }),
    ...(input.linkPassword === undefined || input.linkPassword === '' ? {} : { link_password: input.linkPassword }),
  };
}

export function parseLogin(body: unknown): Session | undefined {
  const data = (body as { data?: Record<string, unknown> } | undefined)?.data;
  if (typeof data !== 'object' || data === null || typeof data.access_token !== 'string' || data.access_token === '' || typeof data.expires_at !== 'string') {
    return undefined;
  }
  const expiresAtMs = Date.parse(data.expires_at);
  return Number.isNaN(expiresAtMs) ? undefined : { token: data.access_token, expiresAtMs };
}
