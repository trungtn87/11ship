import { FailureCode } from './states.js';

export type Outcome<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'failure'; readonly code: FailureCode; readonly retryAfterSeconds?: number };

export const ok = <T>(value: T): Outcome<T> => ({ kind: 'ok', value });
export const failure = (code: FailureCode, retryAfterSeconds?: number): Outcome<never> =>
  retryAfterSeconds === undefined ? { kind: 'failure', code } : { kind: 'failure', code, retryAfterSeconds };

export interface OtpIssued {
  readonly expiresInSeconds: number;
  readonly resendInSeconds: number;
}

export interface SignedInAccount {
  readonly phoneMasked: string;
  readonly fullName: string | null;
  readonly roles: readonly string[];
}

export interface ClientAuthPort {
  requestRegisterOtp(input: { readonly phone: string }): Promise<Outcome<OtpIssued>>;
  verifyRegisterOtp(input: { readonly phone: string; readonly code: string }): Promise<Outcome<void>>;
  register(input: { readonly phone: string; readonly password: string; readonly fullName: string; readonly acceptedTerms: true }): Promise<Outcome<SignedInAccount>>;
  login(input: { readonly phone: string; readonly password: string }): Promise<Outcome<SignedInAccount>>;
  logout(): Promise<Outcome<void>>;
  requestResetOtp(input: { readonly phone: string }): Promise<Outcome<OtpIssued>>;
  verifyResetOtp(input: { readonly phone: string; readonly code: string }): Promise<Outcome<void>>;
  completeReset(input: { readonly newPassword: string }): Promise<Outcome<void>>;
}

export interface ShopDraft {
  readonly name: string;
  readonly contactPhone: string;
  readonly addressText: string;
  readonly zalo: string | null;
  readonly facebook: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly version: number;
}

export interface ShopPort {
  read(): Promise<Outcome<ShopDraft | null>>;
  saveDraft(input: Omit<ShopDraft, 'version'> & { readonly expectedVersion: number | null }): Promise<Outcome<ShopDraft>>;
  complete(input: { readonly expectedVersion: number }): Promise<Outcome<void>>;
}

export interface DriverProfile {
  readonly legalName: string;
  readonly plate: string | null;
  readonly status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
}

export interface DriverPort {
  submit(input: { readonly legalName: string; readonly plate: string | null }): Promise<Outcome<DriverProfile>>;
  read(): Promise<Outcome<DriverProfile | null>>;
}

export interface ClientPorts {
  readonly auth: ClientAuthPort;
  readonly shop: ShopPort;
  readonly driver: DriverPort;
}

const notWired = (): Promise<Outcome<never>> => Promise.resolve(failure('NOT_WIRED'));

export const NOT_WIRED_PORTS: ClientPorts = {
  auth: {
    requestRegisterOtp: notWired,
    verifyRegisterOtp: notWired,
    register: notWired,
    login: notWired,
    logout: notWired,
    requestResetOtp: notWired,
    verifyResetOtp: notWired,
    completeReset: notWired,
  },
  shop: { read: notWired, saveDraft: notWired, complete: notWired },
  driver: { submit: notWired, read: notWired },
};
