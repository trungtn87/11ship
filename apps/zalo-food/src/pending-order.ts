import type { Store } from './cart.js';

export const PENDING_KEY = 'zalo-food-pending-order-v1';
export const PENDING_MAX_AGE_MS = 10 * 60_000;

interface Pending {
  readonly ref: string;
  readonly hash: string;
  readonly atMs: number;
}

const kept = new WeakMap<Store, Pending>();

export function contentHash(content: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(b >>> 0).toString(16)}-${(a >>> 0).toString(16)}-${content.length}`;
}

function readStored(store: Store): Pending | undefined {
  try {
    const raw = store.getItem(PENDING_KEY);
    if (raw === null) {
      return undefined;
    }
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value.ref === 'string' && value.ref !== '' && typeof value.hash === 'string' && typeof value.atMs === 'number') {
      return { ref: value.ref, hash: value.hash, atMs: value.atMs };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function current(store: Store, nowMs: number): Pending | undefined {
  const found = kept.get(store) ?? readStored(store);
  if (found === undefined || nowMs - found.atMs >= PENDING_MAX_AGE_MS) {
    return undefined;
  }
  return found;
}

export function pendingRefFor(store: Store, content: string, nowMs: number, newRef: () => string): string {
  const hash = contentHash(content);
  const found = current(store, nowMs);
  if (found !== undefined && found.hash === hash) {
    return found.ref;
  }
  const next: Pending = { ref: newRef(), hash, atMs: nowMs };
  kept.set(store, next);
  try {
    store.setItem(PENDING_KEY, JSON.stringify(next));
  } catch {
    return next.ref;
  }
  return next.ref;
}

export function clearPendingRef(store: Store): void {
  kept.delete(store);
  try {
    store.removeItem(PENDING_KEY);
  } catch {
    return;
  }
}

export function clearPendingRefIf(store: Store, ref: string): boolean {
  const memory = kept.get(store);
  const stored = readStored(store);
  const matches = memory === undefined ? stored?.ref === ref : memory.ref === ref && (stored === undefined || stored.ref === ref);
  if (!matches) {
    return false;
  }
  clearPendingRef(store);
  return true;
}

export function keepsPendingRef(failure: string, code: string | undefined): boolean {
  return failure === 'network' || failure === 'timeout' || failure === 'unavailable' || failure === 'signed-out' || failure === 'invalid' || (failure === 'conflict' && (code === undefined || code === 'IDEMPOTENCY_BUSY' || code === 'IDEMPOTENCY_KEY_REUSED'));
}
