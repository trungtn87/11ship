import { REAL_TIMERS, Timers } from '../health.js';
import { FailureCode } from '../states.js';
import { ADDRESS_MAX, FACEBOOK_MAX, isCompleteOtp, isValidCoordinatePair, isValidPassword, isValidPhone, isWellFormed, normalizeOptionalLink, normalizePersonName, normalizePlate, normalizeRequiredText, SHOP_NAME_MAX, ZALO_MAX } from '../validation.js';
import {
  AUTH_PATHS,
  AuthIdentity,
  AuthOperation,
  ClientApp,
  deadlineAfter,
  errorCodeOf,
  isConsentVersion,
  isDeviceId,
  isUuid,
  mapHttpFailure,
  MappedFailure,
  parseDriverProfileResponse,
  parseDriverSubmitResponse,
  parseIdentityResponse,
  parseProfileResponse,
  parseServiceAreasResponse,
  parseShopCompleteResponse,
  parseShopProfileResponse,
  parseShopSaveResponse,
  parseOtpIssued,
  parseOtpVerified,
  parseSignInResponse,
  parseRegistrationConfig,
  parseRecoveryAck,
  parseRecoveryConfig,
  RecoveryMode,
  PUBLIC_CONTEXTS,
  PublicContext,
  REGISTER_PURPOSE,
  DriverProfileWire,
  ProfileWire,
  RegistrationVerificationMode,
  ServiceAreaWire,
  ShopProfileWire,
} from './contract.js';
import { FlowGeneration, SessionListener, SessionState, SessionStore, SessionTicket } from './session.js';
import { AUTH_TIMEOUT_MS, createTransport, TransportRequest, TransportResult } from './transport.js';

export type AuthResult<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | {
      readonly kind: 'failure';
      readonly code: FailureCode;
      readonly retryAfterSeconds?: number;
      readonly unresolved: boolean;
    }
  | { readonly kind: 'stale' };

export interface OtpIssued {
  readonly verificationId: string;
  readonly expiresAtMs: number;
  readonly resendAtMs: number;
}

export interface OtpVerified {
  readonly verificationToken: string;
  readonly expiresAtMs: number;
}

export interface SignedIn {
  readonly identity: AuthIdentity;
  readonly expiresAtMs: number;
}

export interface LogoutResult {
  readonly hadSession: boolean;
  readonly serverRevoked: boolean;
  readonly unconfirmedReason?: FailureCode;
}

export interface ProfileView {
  readonly fullName: string;
  readonly version: number;
}

export type ShopView = ShopProfileWire;
export type ServiceAreaChoice = ServiceAreaWire;

export interface ShopSaveInput {
  readonly name: string;
  readonly contactPhone: string;
  readonly addressText: string;
  readonly zalo: string | null;
  readonly facebook: string | null;
  readonly pickup: { readonly lat: number; readonly lng: number } | null;
  readonly serviceAreaId: string | null;
  readonly expectedVersion: number | null;
}

export interface ShopSaved {
  readonly shopId: string;
  readonly version: number;
}

export interface ShopCompleted {
  readonly shopId: string;
  readonly version: number;
}

export type DriverView = DriverProfileWire;

export interface DriverSubmitInput {
  readonly fullName: string;
  readonly plateNumber: string | null;
}

export interface RegisterInput {
  readonly phone: string;
  readonly password: string;
  readonly verificationToken: string;
  readonly fullName: string;
  readonly consent: { readonly termsVersion: string; readonly privacyVersion: string };
}

export type RegisterWithoutProofInput = Omit<RegisterInput, 'verificationToken'>;

export interface LoginInput {
  readonly phone: string;
  readonly password: string;
}

export interface AuthSessionView {
  state(): SessionState;
  identity(): AuthIdentity | undefined;
  subscribe(listener: SessionListener): () => void;
}

export interface AuthClient {
  readonly session: AuthSessionView;
  registrationConfig(): Promise<AuthResult<RegistrationVerificationMode>>;
  recoveryConfig(): Promise<AuthResult<RecoveryMode>>;
  resetPasswordTest(input: { readonly phone: string; readonly password: string }): Promise<AuthResult<'LOGIN'>>;
  cancelPasswordReset(): void;
  requestRegisterOtp(input: { readonly phone: string }): Promise<AuthResult<OtpIssued>>;
  verifyRegisterOtp(input: { readonly verificationId: string; readonly code: string }): Promise<AuthResult<OtpVerified>>;
  resetRegisterFlow(): void;
  register(input: RegisterInput): Promise<AuthResult<SignedIn>>;
  registerWithoutProof(input: RegisterWithoutProofInput): Promise<AuthResult<SignedIn>>;
  login(input: LoginInput): Promise<AuthResult<SignedIn>>;
  me(): Promise<AuthResult<SignedIn>>;
  selectContext(context: PublicContext): Promise<AuthResult<SignedIn>>;
  logout(): Promise<AuthResult<LogoutResult>>;
  readProfile(): Promise<AuthResult<ProfileView | null>>;
  saveProfile(input: { readonly fullName: string; readonly expectedVersion: number }): Promise<AuthResult<ProfileView>>;
  readShop(): Promise<AuthResult<ShopView | null>>;
  readServiceAreas(): Promise<AuthResult<readonly ServiceAreaChoice[]>>;
  saveShop(input: ShopSaveInput): Promise<AuthResult<ShopSaved>>;
  completeShop(input: { readonly expectedVersion: number }): Promise<AuthResult<ShopCompleted>>;
  readDriver(): Promise<AuthResult<DriverView | null>>;
  submitDriver(input: DriverSubmitInput): Promise<AuthResult<{ readonly driverId: string }>>;
  dispose(): void;
}

export interface AuthClientOptions {
  readonly fetch: typeof fetch;
  readonly app: ClientApp;
  readonly sessionStore?: SessionStore;
  readonly baseUrl?: string;
  readonly timers?: Timers;
  readonly timeoutMs?: number;
  readonly newKey?: () => string;
  readonly deviceId?: string;
}

type Intent = 'recoveryReset' | 'register' | 'login' | 'context' | 'profile' | 'shopSave' | 'shopComplete' | 'driverSubmit';
const NO_RETRY: undefined = undefined;

const fail = (code: FailureCode, unresolved = false, retryAfterSeconds?: number): AuthResult<never> =>
  retryAfterSeconds === undefined ? { kind: 'failure', code, unresolved } : { kind: 'failure', code, unresolved, retryAfterSeconds };

type Classified<B> = { readonly kind: 'ok'; readonly body: B } | { readonly kind: 'failure'; readonly result: AuthResult<never>; readonly mapped: MappedFailure | undefined } | { readonly kind: 'aborted' };

export function createAuthClient(options: AuthClientOptions): AuthClient {
  const timers = options.timers ?? REAL_TIMERS;
  const store = options.sessionStore ?? new SessionStore(() => timers.now());
  const registerFlow = new FlowGeneration();
  const transport = createTransport({ fetch: options.fetch, ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }), timers, timeoutMs: options.timeoutMs ?? AUTH_TIMEOUT_MS });
  const newKey = options.newKey ?? ((): string => crypto.randomUUID());
  const deviceId = options.deviceId ?? `web-${crypto.randomUUID()}`;
  if (!isDeviceId(deviceId)) {
    throw new RangeError('deviceId does not match the device id grammar');
  }
  const device = { device_id: deviceId, platform: 'WEB', app: options.app } as const;

  interface IntentEntry {
    readonly key: string;
    readonly body: string;
  }
  const intents = new Map<Intent, IntentEntry>();
  const running = new Map<string, { readonly body: string; readonly promise: Promise<AuthResult<unknown>> }>();
  interface LogoutEntry {
    readonly token: string;
    readonly promise: Promise<AuthResult<LogoutResult>>;
  }
  let logoutRun: LogoutEntry | undefined;

  const keyFor = (intent: Intent, body: string): IntentEntry => {
    const current = intents.get(intent);
    if (current !== undefined && current.body === body) {
      return current;
    }
    const entry: IntentEntry = { key: newKey(), body };
    intents.set(intent, entry);
    return entry;
  };
  const dropIntent = (intent: Intent, entry: IntentEntry): void => {
    if (intents.get(intent) === entry) {
      intents.delete(intent);
    }
  };
  let seenGeneration = store.ticket().generation;
  store.subscribe(() => {
    const generation = store.ticket().generation;
    if (generation !== seenGeneration) {
      seenGeneration = generation;
      intents.delete('context');
      intents.delete('profile');
      intents.delete('shopSave');
      intents.delete('shopComplete');
      intents.delete('driverSubmit');
    }
  });

  function single<T>(name: string, body: string, start: () => Promise<AuthResult<T>>): Promise<AuthResult<T>> {
    const current = running.get(name);
    if (current !== undefined) {
      return current.body === body ? (current.promise as Promise<AuthResult<T>>) : Promise.resolve(fail('IN_PROGRESS'));
    }
    const promise: Promise<AuthResult<T>> = start().finally(() => {
      if (running.get(name)?.promise === promise) {
        running.delete(name);
      }
    });
    running.set(name, { body, promise });
    return promise;
  }

  function classify<B>(operation: AuthOperation, result: TransportResult, expectedStatus: number | readonly number[], parse: (body: unknown) => B | undefined): Classified<B> {
    const keyed = operation === 'recoveryReset' || operation === 'register' || operation === 'login' || operation === 'context' || operation === 'profileSave' || operation === 'shopSave' || operation === 'shopComplete' || operation === 'driverSubmit';
    switch (result.kind) {
      case 'aborted':
        return { kind: 'aborted' };
      case 'timeout':
        return { kind: 'failure', result: fail('TIMEOUT', keyed), mapped: undefined };
      case 'network':
        return { kind: 'failure', result: fail('OFFLINE', keyed), mapped: undefined };
      case 'response': {
        if (typeof expectedStatus === 'number' ? result.status === expectedStatus : expectedStatus.includes(result.status)) {
          const parsed = parse(result.body);
          return parsed === undefined ? { kind: 'failure', result: fail('BAD_RESPONSE', keyed), mapped: undefined } : { kind: 'ok', body: parsed };
        }
        if (result.status >= 200 && result.status < 300) {
          return { kind: 'failure', result: fail('BAD_RESPONSE', keyed), mapped: undefined };
        }
        const mapped = mapHttpFailure(operation, result.status, errorCodeOf(result.body));
        return { kind: 'failure', result: fail(mapped.code, mapped.unresolved, mapped.code === 'RATE_LIMITED' ? result.retryAfterSeconds : undefined), mapped };
      }
    }
  }

  function settle(intent: Intent, entry: IntentEntry, answer: AuthResult<unknown>): void {
    if (answer.kind !== 'failure' || !answer.unresolved) {
      dropIntent(intent, entry);
    }
  }

  function registrationConfig(): Promise<AuthResult<RegistrationVerificationMode>> {
    return single('config', '', async () => {
      const result = await transport.send({ method: 'GET', path: AUTH_PATHS.config });
      const outcome = classify('config', result, 200, parseRegistrationConfig);
      if (outcome.kind === 'aborted') {
        return { kind: 'stale' };
      }
      return outcome.kind === 'failure' ? (outcome.result as AuthResult<RegistrationVerificationMode>) : { kind: 'ok', value: outcome.body };
    });
  }

  function recoveryConfig(): Promise<AuthResult<RecoveryMode>> {
    return single('recoveryConfig', '', async () => {
      const result = await transport.send({ method: 'GET', path: AUTH_PATHS.recoveryConfig });
      const outcome = classify('recoveryConfig', result, 200, parseRecoveryConfig);
      if (outcome.kind === 'aborted') {
        return { kind: 'stale' };
      }
      return outcome.kind === 'failure' ? (outcome.result as AuthResult<RecoveryMode>) : { kind: 'ok', value: outcome.body };
    });
  }

  let recoveryGeneration = 0;

  function resetPasswordTest(input: { readonly phone: string; readonly password: string }): Promise<AuthResult<'LOGIN'>> {
    if (typeof input.phone !== 'string' || !isValidPhone(input.phone)) {
      return Promise.resolve(fail('INVALID_PHONE'));
    }
    if (typeof input.password !== 'string' || !isValidPassword(input.password)) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({ phone: input.phone.trim(), password: input.password });
    return single('recoveryReset', body, async () => {
      const generation = recoveryGeneration;
      const entry = keyFor('recoveryReset', body);
      const result = await transport.send({ method: 'POST', path: AUTH_PATHS.recoveryReset, body, idempotencyKey: entry.key });
      if (generation !== recoveryGeneration) {
        dropIntent('recoveryReset', entry);
        return { kind: 'stale' };
      }
      const outcome = classify('recoveryReset', result, 200, parseRecoveryAck);
      if (outcome.kind === 'aborted') {
        return { kind: 'stale' };
      }
      const answer: AuthResult<'LOGIN'> = outcome.kind === 'failure' ? (outcome.result as AuthResult<'LOGIN'>) : { kind: 'ok', value: outcome.body };
      settle('recoveryReset', entry, answer);
      return answer;
    });
  }

  function cancelPasswordReset(): void {
    recoveryGeneration += 1;
    intents.delete('recoveryReset');
    running.delete('recoveryReset');
  }

  function requestRegisterOtp(input: { readonly phone: string }): Promise<AuthResult<OtpIssued>> {
    if (typeof input.phone !== 'string' || !isValidPhone(input.phone)) {
      return Promise.resolve(fail('INVALID_PHONE'));
    }
    const phone = input.phone.trim();
    const body = JSON.stringify({ phone, purpose: REGISTER_PURPOSE });
    return single('otpRequest', body, async () => {
      const ticket = registerFlow.ticket();
      const startedAt = timers.now();
      const result = await transport.send({ method: 'POST', path: AUTH_PATHS.requestOtp, body });
      const receivedAt = timers.now();
      if (!registerFlow.isCurrent(ticket)) {
        return { kind: 'stale' };
      }
      const outcome = classify('otpRequest', result, 201, parseOtpIssued);
      if (outcome.kind === 'aborted') {
        return { kind: 'stale' };
      }
      if (outcome.kind === 'failure') {
        return outcome.result as AuthResult<OtpIssued>;
      }
      return {
        kind: 'ok',
        value: { verificationId: outcome.body.verificationId, expiresAtMs: deadlineAfter(startedAt, outcome.body.expiresInSeconds), resendAtMs: deadlineAfter(receivedAt, outcome.body.resendAfterSeconds) },
      };
    });
  }

  function verifyRegisterOtp(input: { readonly verificationId: string; readonly code: string }): Promise<AuthResult<OtpVerified>> {
    if (!isUuid(input.verificationId)) {
      return Promise.resolve(fail('OTP_INVALID'));
    }
    if (typeof input.code !== 'string' || !isCompleteOtp(input.code)) {
      return Promise.resolve(fail('OTP_INVALID'));
    }
    const body = JSON.stringify({ otp: input.code });
    return single(`otpVerify:${input.verificationId}`, body, async () => {
      const ticket = registerFlow.ticket();
      const startedAt = timers.now();
      const result = await transport.send({ method: 'POST', path: AUTH_PATHS.verifyOtp(input.verificationId), body });
      if (!registerFlow.isCurrent(ticket)) {
        return { kind: 'stale' };
      }
      const outcome = classify('otpVerify', result, 200, parseOtpVerified);
      if (outcome.kind === 'aborted') {
        return { kind: 'stale' };
      }
      if (outcome.kind === 'failure') {
        return outcome.result as AuthResult<OtpVerified>;
      }
      return { kind: 'ok', value: { verificationToken: outcome.body.verificationToken, expiresAtMs: deadlineAfter(startedAt, outcome.body.expiresInSeconds) } };
    });
  }

  function signIn(intent: 'register' | 'login', path: string, body: string): Promise<AuthResult<SignedIn>> {
    return single(intent, body, async () => {
      const ticket = store.ticket();
      const flowTicket = registerFlow.ticket();
      const entry = keyFor(intent, body);
      const result = await transport.send({ method: 'POST', path, body, idempotencyKey: entry.key });
      if (intent === 'register' && !registerFlow.isCurrent(flowTicket)) {
        dropIntent(intent, entry);
        return { kind: 'stale' };
      }
      const outcome = classify(intent, result, intent === 'register' ? 201 : 200, parseSignInResponse);
      if (outcome.kind === 'aborted') {
        return { kind: 'stale' };
      }
      const answer: AuthResult<SignedIn> =
        outcome.kind === 'failure'
          ? (outcome.result as AuthResult<SignedIn>)
          : (() => {
              const applied = store.establish(ticket, outcome.body.accessToken, outcome.body.identity, outcome.body.session.expiresAtMs);
              return applied ? { kind: 'ok', value: { identity: outcome.body.identity, expiresAtMs: outcome.body.session.expiresAtMs } } : { kind: 'stale' };
            })();
      if (answer.kind === 'ok' && intent === 'register') {
        registerFlow.reset();
      }
      if (answer.kind === 'failure' && !store.isCurrent(ticket)) {
        dropIntent(intent, entry);
        return { kind: 'stale' };
      }
      settle(intent, entry, answer);
      return answer;
    });
  }

  function registerUser(input: RegisterInput): Promise<AuthResult<SignedIn>> {
    const fullName = typeof input.fullName === 'string' ? normalizePersonName(input.fullName) : undefined;
    if (typeof input.phone !== 'string' || !isValidPhone(input.phone)) {
      return Promise.resolve(fail('INVALID_PHONE'));
    }
    if (
      typeof input.password !== 'string' ||
      !isValidPassword(input.password) ||
      fullName === undefined ||
      typeof input.verificationToken !== 'string' ||
      input.verificationToken.length < 1 ||
      input.verificationToken.length > 256 ||
      !isConsentVersion(input.consent?.termsVersion) ||
      !isConsentVersion(input.consent?.privacyVersion)
    ) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({
      phone: input.phone.trim(),
      password: input.password,
      verification_token: input.verificationToken,
      device,
      full_name: fullName,
      consent: { terms_version: input.consent.termsVersion, privacy_version: input.consent.privacyVersion },
    });
    return signIn('register', AUTH_PATHS.register, body);
  }

  function registerWithoutProof(input: RegisterWithoutProofInput): Promise<AuthResult<SignedIn>> {
    const fullName = typeof input.fullName === 'string' ? normalizePersonName(input.fullName) : undefined;
    if (typeof input.phone !== 'string' || !isValidPhone(input.phone)) {
      return Promise.resolve(fail('INVALID_PHONE'));
    }
    if (
      typeof input.password !== 'string' ||
      !isValidPassword(input.password) ||
      fullName === undefined ||
      !isConsentVersion(input.consent?.termsVersion) ||
      !isConsentVersion(input.consent?.privacyVersion)
    ) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({
      phone: input.phone.trim(),
      password: input.password,
      device,
      full_name: fullName,
      consent: { terms_version: input.consent.termsVersion, privacy_version: input.consent.privacyVersion },
    });
    return signIn('register', AUTH_PATHS.register, body);
  }

  function login(input: LoginInput): Promise<AuthResult<SignedIn>> {
    if (typeof input.phone !== 'string' || !isValidPhone(input.phone)) {
      return Promise.resolve(fail('INVALID_PHONE'));
    }
    if (typeof input.password !== 'string' || input.password.length < 1 || input.password.length > 1024 || !isWellFormed(input.password)) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    return signIn('login', AUTH_PATHS.login, JSON.stringify({ phone: input.phone.trim(), password: input.password, device }));
  }

  async function identityCall(operation: 'me' | 'context', request: Omit<TransportRequest, 'bearer' | 'signal'>, pending: { readonly intent: Intent; readonly entry: IntentEntry } | undefined): Promise<AuthResult<SignedIn>> {
    const ticket = store.ticket();
    const bearer = store.bearer();
    if (bearer === undefined) {
      return fail('SESSION_EXPIRED');
    }
    const controller = new AbortController();
    const untrack = store.track(controller);
    let result: TransportResult;
    try {
      result = await transport.send({ ...request, bearer, signal: controller.signal });
    } finally {
      untrack();
    }
    const outcome = classify(operation, result, 200, parseIdentityResponse);
    if (outcome.kind === 'aborted' || !store.isCurrent(ticket)) {
      return { kind: 'stale' };
    }
    if (outcome.kind === 'failure') {
      if (outcome.mapped?.sessionInvalid === true) {
        store.invalidate(ticket);
      }
      if (pending !== undefined) {
        settle(pending.intent, pending.entry, outcome.result);
      }
      return outcome.result as AuthResult<SignedIn>;
    }
    const applied = store.refresh(ticket, outcome.body.identity, outcome.body.session.expiresAtMs);
    if (pending !== undefined) {
      dropIntent(pending.intent, pending.entry);
    }
    return applied ? { kind: 'ok', value: { identity: outcome.body.identity, expiresAtMs: outcome.body.session.expiresAtMs } } : { kind: 'stale' };
  }

  function me(): Promise<AuthResult<SignedIn>> {
    return single('me', '', () => identityCall('me', { method: 'GET', path: AUTH_PATHS.me }, NO_RETRY));
  }

  function selectContext(context: PublicContext): Promise<AuthResult<SignedIn>> {
    if (!(PUBLIC_CONTEXTS as readonly string[]).includes(context)) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({ context });
    return single('context', body, () => {
      const entry = keyFor('context', body);
      return identityCall('context', { method: 'POST', path: AUTH_PATHS.context, body, idempotencyKey: entry.key }, { intent: 'context', entry });
    });
  }

  async function profileCall(
    operation: 'profileRead' | 'profileSave',
    request: Omit<TransportRequest, 'bearer' | 'signal'>,
    pending: { readonly intent: Intent; readonly entry: IntentEntry } | undefined,
  ): Promise<AuthResult<ProfileView | null>> {
    const ticket = store.ticket();
    const bearer = store.bearer();
    const identity = store.identity();
    if (bearer === undefined || identity === undefined) {
      return fail('SESSION_EXPIRED');
    }
    const controller = new AbortController();
    const untrack = store.track(controller);
    let result: TransportResult;
    try {
      result = await transport.send({ ...request, bearer, signal: controller.signal });
    } finally {
      untrack();
    }
    const outcome = classify<ProfileWire | null>(operation, result, 200, parseProfileResponse);
    if (outcome.kind === 'aborted' || !store.isCurrent(ticket)) {
      return { kind: 'stale' };
    }
    if (outcome.kind === 'failure') {
      if (outcome.mapped?.sessionInvalid === true) {
        store.invalidate(ticket);
      }
      if (pending !== undefined) {
        settle(pending.intent, pending.entry, outcome.result);
      }
      return outcome.result as AuthResult<ProfileView | null>;
    }
    if (pending !== undefined) {
      dropIntent(pending.intent, pending.entry);
    }
    const profile = outcome.body;
    if ((profile !== null && profile.userId !== identity.userId) || (profile === null && operation === 'profileSave')) {
      return fail('BAD_RESPONSE');
    }
    if (profile === null) {
      return { kind: 'ok', value: null };
    }
    return store.updateProfile(ticket, profile.fullName, profile.version) ? { kind: 'ok', value: { fullName: profile.fullName, version: profile.version } } : { kind: 'stale' };
  }

  function readProfile(): Promise<AuthResult<ProfileView | null>> {
    return single('profileRead', '', () => profileCall('profileRead', { method: 'GET', path: AUTH_PATHS.profile }, NO_RETRY));
  }

  function saveProfile(input: { readonly fullName: string; readonly expectedVersion: number }): Promise<AuthResult<ProfileView>> {
    const fullName = typeof input.fullName === 'string' ? normalizePersonName(input.fullName) : undefined;
    if (fullName === undefined || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({ full_name: fullName, expected_version: input.expectedVersion });
    return single('profileSave', body, async () => {
      const entry = keyFor('profile', body);
      const answer = await profileCall('profileSave', { method: 'PUT', path: AUTH_PATHS.profile, body, idempotencyKey: entry.key }, { intent: 'profile', entry });
      return answer as AuthResult<ProfileView>;
    });
  }

  async function shopCall<T>(
    operation: 'shopRead' | 'shopSave' | 'shopComplete' | 'shopAreas' | 'driverRead' | 'driverSubmit',
    request: Omit<TransportRequest, 'bearer' | 'signal'>,
    expectedStatus: number | readonly number[],
    parse: (body: unknown) => T | undefined,
    pending: { readonly intent: Intent; readonly entry: IntentEntry } | undefined,
  ): Promise<AuthResult<T>> {
    const ticket = store.ticket();
    const bearer = store.bearer();
    if (bearer === undefined) {
      return fail('SESSION_EXPIRED');
    }
    const controller = new AbortController();
    const untrack = store.track(controller);
    let result: TransportResult;
    try {
      result = await transport.send({ ...request, bearer, signal: controller.signal });
    } finally {
      untrack();
    }
    const outcome = classify<T>(operation, result, expectedStatus, parse);
    if (outcome.kind === 'aborted' || !store.isCurrent(ticket)) {
      return { kind: 'stale' };
    }
    if (outcome.kind === 'failure') {
      if (outcome.mapped?.sessionInvalid === true) {
        store.invalidate(ticket);
      }
      if (pending !== undefined) {
        settle(pending.intent, pending.entry, outcome.result);
      }
      return outcome.result as AuthResult<T>;
    }
    if (pending !== undefined) {
      dropIntent(pending.intent, pending.entry);
    }
    return { kind: 'ok', value: outcome.body };
  }

  function readShop(): Promise<AuthResult<ShopView | null>> {
    return single('shopRead', '', () => shopCall<ShopView | null>('shopRead', { method: 'GET', path: AUTH_PATHS.shopProfile }, 200, parseShopProfileResponse, NO_RETRY));
  }

  function readServiceAreas(): Promise<AuthResult<readonly ServiceAreaChoice[]>> {
    return single('shopAreas', '', () => shopCall<readonly ServiceAreaChoice[]>('shopAreas', { method: 'GET', path: AUTH_PATHS.shopServiceAreas }, 200, parseServiceAreasResponse, NO_RETRY));
  }

  function saveShop(input: ShopSaveInput): Promise<AuthResult<ShopSaved>> {
    const name = typeof input.name === 'string' ? normalizeRequiredText(input.name, SHOP_NAME_MAX) : undefined;
    const address = typeof input.addressText === 'string' ? normalizeRequiredText(input.addressText, ADDRESS_MAX) : undefined;
    if (typeof input.contactPhone !== 'string' || !isValidPhone(input.contactPhone)) {
      return Promise.resolve(fail('INVALID_PHONE'));
    }
    const zalo = input.zalo === null ? ({ ok: true, value: null } as const) : normalizeOptionalLink(input.zalo, ZALO_MAX);
    const facebook = input.facebook === null ? ({ ok: true, value: null } as const) : normalizeOptionalLink(input.facebook, FACEBOOK_MAX);
    if (
      name === undefined ||
      address === undefined ||
      !zalo.ok ||
      !facebook.ok ||
      (input.pickup !== null && !isValidCoordinatePair(input.pickup.lat, input.pickup.lng)) ||
      !(input.serviceAreaId === null || isUuid(input.serviceAreaId)) ||
      !(input.expectedVersion === null || (Number.isSafeInteger(input.expectedVersion) && input.expectedVersion >= 1))
    ) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({
      name,
      contact_phone: input.contactPhone.trim(),
      address_text: address,
      zalo: zalo.value,
      facebook: facebook.value,
      pickup_lat: input.pickup === null ? null : input.pickup.lat,
      pickup_lng: input.pickup === null ? null : input.pickup.lng,
      service_area_id: input.serviceAreaId,
      expected_version: input.expectedVersion,
    });
    return single('shopSave', body, async () => {
      const entry = keyFor('shopSave', body);
      return shopCall<ShopSaved>('shopSave', { method: 'PUT', path: AUTH_PATHS.shopProfile, body, idempotencyKey: entry.key }, [200, 201], parseShopSaveResponse, { intent: 'shopSave', entry });
    });
  }

  function completeShop(input: { readonly expectedVersion: number }): Promise<AuthResult<ShopCompleted>> {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({ expected_version: input.expectedVersion });
    return single('shopComplete', body, async () => {
      const entry = keyFor('shopComplete', body);
      return shopCall<ShopCompleted>('shopComplete', { method: 'POST', path: AUTH_PATHS.shopComplete, body, idempotencyKey: entry.key }, 200, parseShopCompleteResponse, { intent: 'shopComplete', entry });
    });
  }

  function readDriver(): Promise<AuthResult<DriverView | null>> {
    return single('driverRead', '', () => shopCall<DriverView | null>('driverRead', { method: 'GET', path: AUTH_PATHS.driverMe }, 200, parseDriverProfileResponse, NO_RETRY));
  }

  function submitDriver(input: DriverSubmitInput): Promise<AuthResult<{ readonly driverId: string }>> {
    const fullName = typeof input.fullName === 'string' ? normalizePersonName(input.fullName) : undefined;
    const plate = input.plateNumber === null ? ({ ok: true, value: null } as const) : typeof input.plateNumber === 'string' ? normalizePlate(input.plateNumber) : ({ ok: false } as const);
    if (fullName === undefined || !plate.ok) {
      return Promise.resolve(fail('BAD_REQUEST'));
    }
    const body = JSON.stringify({ full_name: fullName, plate_number: plate.value });
    return single('driverSubmit', body, async () => {
      const entry = keyFor('driverSubmit', body);
      return shopCall<{ readonly driverId: string }>('driverSubmit', { method: 'POST', path: AUTH_PATHS.driverOnboarding, body, idempotencyKey: entry.key }, 201, parseDriverSubmitResponse, { intent: 'driverSubmit', entry });
    });
  }

  function logout(): Promise<AuthResult<LogoutResult>> {
    const token = store.bearer();
    if (logoutRun !== undefined && (token === undefined || token === logoutRun.token)) {
      return logoutRun.promise;
    }
    store.clear();
    intents.clear();
    running.clear();
    registerFlow.reset();
    if (token === undefined) {
      return Promise.resolve({ kind: 'ok', value: { hadSession: false, serverRevoked: false } });
    }
    const run = (async (): Promise<AuthResult<LogoutResult>> => {
      const result = await transport.send({ method: 'POST', path: AUTH_PATHS.logout, body: '{}', bearer: token });
      if (result.kind === 'response' && result.status === 204) {
        return { kind: 'ok', value: { hadSession: true, serverRevoked: true } };
      }
      const reason: FailureCode =
        result.kind === 'timeout'
          ? 'TIMEOUT'
          : result.kind === 'network'
            ? 'OFFLINE'
            : result.kind === 'response'
              ? mapHttpFailure('logout', result.status, errorCodeOf(result.body)).code
              : 'UNKNOWN';
      return { kind: 'ok', value: { hadSession: true, serverRevoked: false, unconfirmedReason: reason } };
    })().finally(() => {
      if (logoutRun?.promise === run) {
        logoutRun = undefined;
      }
    });
    logoutRun = { token, promise: run };
    return run;
  }

  function dispose(): void {
    store.clear();
    intents.clear();
    running.clear();
    registerFlow.reset();
    recoveryGeneration += 1;
  }

  const session: AuthSessionView = {
    state: () => store.state(),
    identity: () => store.identity(),
    subscribe: (listener) => store.subscribe(listener),
  };

  function resetRegisterFlow(): void {
    registerFlow.reset();
    intents.delete('register');
    running.delete('register');
  }

  return { session, recoveryConfig, resetPasswordTest, cancelPasswordReset, registrationConfig, requestRegisterOtp, verifyRegisterOtp, resetRegisterFlow, register: registerUser, registerWithoutProof, login, me, selectContext, logout, readProfile, saveProfile, readShop, readServiceAreas, saveShop, completeShop, readDriver, submitDriver, dispose };
}

export type { SessionTicket };
