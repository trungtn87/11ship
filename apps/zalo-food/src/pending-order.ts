import type { Store } from './cart.js';

export const PENDING_KEY = 'zalo-food-pending-order-v1';
export const PENDING_MAX_AGE_MS = 10 * 60_000;

export function pendingRefFor(store: Store, content: string, nowMs: number, newRef: () => string): string {
  try {
    const raw = store.getItem(PENDING_KEY);
    if (raw !== null) {
      const value = JSON.parse(raw) as Record<string, unknown>;
      if (value.content === content && typeof value.ref === 'string' && value.ref !== '' && typeof value.atMs === 'number' && nowMs - value.atMs < PENDING_MAX_AGE_MS) {
        return value.ref;
      }
    }
  } catch {
    clearPendingRef(store);
  }
  const ref = newRef();
  try {
    store.setItem(PENDING_KEY, JSON.stringify({ ref, content, atMs: nowMs }));
  } catch {
    return ref;
  }
  return ref;
}

export function clearPendingRef(store: Store): void {
  try {
    store.removeItem(PENDING_KEY);
  } catch {
    return;
  }
}

export function keepsPendingRef(failure: string, code: string | undefined): boolean {
  return failure === 'network' || failure === 'timeout' || failure === 'unavailable' || failure === 'signed-out' || (failure === 'conflict' && (code === undefined || code === 'IDEMPOTENCY_BUSY'));
}
