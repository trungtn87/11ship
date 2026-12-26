import type { Store } from './cart.js';
import { loginRequest, OrderError } from './orders-api.js';
import type { Answer } from './orders-api.js';
import { clearSession, deviceId, loadSession, loginBody, parseLogin, saveSession } from './session.js';
import type { Session } from './session.js';
import type { ZaloCredentials } from './zalo.js';

export interface AuthDeps {
  readonly store: Store;
  readonly now: () => number;
  readonly random: () => string;
  readonly credentials: () => Promise<ZaloCredentials | undefined>;
  readonly linkPassword?: () => string | undefined;
  readonly send: (request: { readonly method: 'POST'; readonly path: string; readonly body: string }) => Promise<Answer>;
}

export type SignIn = { readonly kind: 'ok'; readonly session: Session } | { readonly kind: 'declined' } | { readonly kind: 'failed'; readonly error: OrderError };

export function currentSession(deps: Pick<AuthDeps, 'store' | 'now'>): Session | undefined {
  return loadSession(deps.store, deps.now());
}

export function signOut(store: Store): void {
  clearSession(store);
}

export async function signIn(deps: AuthDeps, fullName: string | undefined): Promise<SignIn> {
  const existing = currentSession(deps);
  if (existing !== undefined) {
    return { kind: 'ok', session: existing };
  }
  const credentials = await deps.credentials();
  if (credentials === undefined) {
    return { kind: 'declined' };
  }
  try {
    const body = await loginRequest(deps.send, loginBody({ accessToken: credentials.accessToken, phoneToken: credentials.phoneToken, deviceId: deviceId(deps.store, deps.random), fullName, linkPassword: deps.linkPassword?.() }));
    const session = parseLogin(body);
    if (session === undefined) {
      return { kind: 'failed', error: new OrderError('invalid', undefined) };
    }
    saveSession(deps.store, session);
    return { kind: 'ok', session };
  } catch (error) {
    return { kind: 'failed', error: error instanceof OrderError ? error : new OrderError('network', undefined) };
  }
}
