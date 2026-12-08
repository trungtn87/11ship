import { AuthIdentity } from './contract.js';

export interface SessionTicket {
  readonly generation: number;
}

export type SessionState =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'authenticated'; readonly identity: AuthIdentity; readonly expiresAtMs: number };

export type SessionListener = (state: SessionState) => void;

export class SessionStore {
  #generation = 0;
  #token: string | undefined;
  #identity: AuthIdentity | undefined;
  #expiresAtMs = 0;
  readonly #listeners = new Set<SessionListener>();
  readonly #inflight = new Set<AbortController>();
  readonly #now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }

  ticket(): SessionTicket {
    return { generation: this.#generation };
  }

  isCurrent(ticket: SessionTicket): boolean {
    return ticket.generation === this.#generation;
  }

  state(): SessionState {
    this.#expireIfDue();
    return this.#identity === undefined ? { kind: 'anonymous' } : { kind: 'authenticated', identity: this.#identity, expiresAtMs: this.#expiresAtMs };
  }

  identity(): AuthIdentity | undefined {
    this.#expireIfDue();
    return this.#identity;
  }

  bearer(): string | undefined {
    this.#expireIfDue();
    return this.#token;
  }

  subscribe(listener: SessionListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  track(controller: AbortController): () => void {
    this.#inflight.add(controller);
    return () => {
      this.#inflight.delete(controller);
    };
  }

  establish(ticket: SessionTicket, token: string, identity: AuthIdentity, expiresAtMs: number): boolean {
    if (!this.isCurrent(ticket)) {
      return false;
    }
    this.#advance();
    this.#token = token;
    this.#identity = identity;
    this.#expiresAtMs = expiresAtMs;
    this.#emit();
    return true;
  }

  refresh(ticket: SessionTicket, identity: AuthIdentity, expiresAtMs: number): boolean {
    if (!this.isCurrent(ticket) || this.#token === undefined) {
      return false;
    }
    this.#identity = identity;
    this.#expiresAtMs = expiresAtMs;
    this.#emit();
    return true;
  }

  updateProfile(ticket: SessionTicket, fullName: string, version: number): boolean {
    if (!this.isCurrent(ticket) || this.#token === undefined || this.#identity === undefined) {
      return false;
    }
    this.#identity = { ...this.#identity, profile: { fullName, version } };
    this.#emit();
    return true;
  }

  invalidate(ticket: SessionTicket): boolean {
    if (!this.isCurrent(ticket)) {
      return false;
    }
    this.clear();
    return true;
  }

  clear(): void {
    this.#advance();
    this.#token = undefined;
    this.#identity = undefined;
    this.#expiresAtMs = 0;
    for (const controller of [...this.#inflight]) {
      controller.abort();
    }
    this.#inflight.clear();
    this.#emit();
  }

  #expireIfDue(): void {
    if (this.#token !== undefined && this.#now() >= this.#expiresAtMs) {
      this.clear();
    }
  }

  #advance(): void {
    this.#generation += 1;
  }

  #emit(): void {
    const state: SessionState = this.#identity === undefined ? { kind: 'anonymous' } : { kind: 'authenticated', identity: this.#identity, expiresAtMs: this.#expiresAtMs };
    for (const listener of [...this.#listeners]) {
      listener(state);
    }
  }
}

export class FlowGeneration {
  #generation = 0;
  ticket(): SessionTicket {
    return { generation: this.#generation };
  }
  isCurrent(ticket: SessionTicket): boolean {
    return ticket.generation === this.#generation;
  }
  reset(): void {
    this.#generation += 1;
  }
}
