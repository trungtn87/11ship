import { AuthClient, AuthResult, OtpIssued, SignedIn } from './auth/client.js';
import { deadlineAfter, RegistrationVerificationMode } from './auth/contract.js';
import { ConsentOffer } from './consent.js';
import { FlowStore } from './screen.js';
import { FailureCode } from './states.js';

export const REGISTER_FLOW = 'register-otp';

export interface RegisterForm {
  readonly fullName: string;
  readonly phone: string;
  readonly password: string;
}

export interface RegisterView {
  readonly phone: string;
  readonly challenge: OtpIssued;
  readonly stage: 'otp' | 'register' | 'failed';
  readonly failure?: { readonly code: FailureCode };
  readonly busy: boolean;
}

export type RegisterStepResult =
  | { readonly kind: 'ok'; readonly value: SignedIn }
  | { readonly kind: 'failure'; readonly where: 'verify' | 'register'; readonly code: FailureCode; readonly retryAfterSeconds?: number; readonly unresolved: boolean }
  | { readonly kind: 'stale' };

export interface RegisterController {
  readonly consent: ConsentOffer;
  loadMode(): Promise<AuthResult<RegistrationVerificationMode>>;
  mode(): RegistrationVerificationMode | undefined;
  registerDirect(form: RegisterForm): Promise<RegisterStepResult>;
  begin(form: RegisterForm): Promise<AuthResult<OtpIssued>>;
  view(): RegisterView | undefined;
  verify(code: string): Promise<RegisterStepResult>;
  retryRegister(): Promise<RegisterStepResult>;
  resend(): Promise<AuthResult<OtpIssued>>;
  cancel(): void;
}

interface State {
  readonly form: RegisterForm;
  challenge: OtpIssued;
  proof: string | undefined;
  stage: 'otp' | 'register' | 'failed';
  failure: FailureCode | undefined;
  busy: boolean;
}

const IN_PROGRESS_RESULT: RegisterStepResult = { kind: 'failure', where: 'verify', code: 'IN_PROGRESS', unresolved: false };

export interface RegisterControllerOptions {
  readonly auth: AuthClient;
  readonly flows: FlowStore;
  readonly consent: ConsentOffer;
  readonly now?: () => number;
}

export function createRegisterController(options: RegisterControllerOptions): RegisterController {
  const { auth, flows, consent } = options;
  const now = options.now ?? ((): number => Date.now());
  let state: State | undefined;
  let beginRun: { readonly phone: string; readonly promise: Promise<AuthResult<OtpIssued>> } | undefined;
  let serverMode: RegistrationVerificationMode | undefined;
  let modeRun: Promise<AuthResult<RegistrationVerificationMode>> | undefined;
  let directRun: { readonly form: RegisterForm; readonly promise: Promise<RegisterStepResult> } | undefined;

  const wipe = (): void => {
    state = undefined;
    beginRun = undefined;
    directRun = undefined;
    flows.end(REGISTER_FLOW);
  };

  const cancel = (): void => {
    auth.resetRegisterFlow();
    wipe();
  };

  const view = (): RegisterView | undefined =>
    state === undefined
      ? undefined
      : {
          phone: state.form.phone,
          challenge: state.challenge,
          stage: state.stage,
          busy: state.busy,
          ...(state.failure === undefined ? {} : { failure: { code: state.failure } }),
        };

  function loadMode(): Promise<AuthResult<RegistrationVerificationMode>> {
    if (modeRun !== undefined) {
      return modeRun;
    }
    const run: Promise<AuthResult<RegistrationVerificationMode>> = auth.registrationConfig().then((result) => {
      if (modeRun === run) {
        modeRun = undefined;
      }
      serverMode = result.kind === 'ok' ? result.value : undefined;
      return result;
    });
    modeRun = run;
    return run;
  }

  function registerDirect(form: RegisterForm): Promise<RegisterStepResult> {
    if (serverMode !== 'DISABLED_TEST') {
      return Promise.resolve({ kind: 'failure', where: 'register', code: 'UNKNOWN', unresolved: false });
    }
    const phone = form.phone.trim();
    const current = directRun;
    if (current !== undefined) {
      const same = current.form.phone === phone && current.form.fullName === form.fullName && current.form.password === form.password;
      return same ? current.promise : Promise.resolve({ kind: 'failure', where: 'register', code: 'IN_PROGRESS', unresolved: false });
    }
    const kept: RegisterForm = { fullName: form.fullName, phone, password: form.password };
    const promise: Promise<RegisterStepResult> = auth
      .registerWithoutProof({
        phone,
        password: form.password,
        fullName: form.fullName,
        consent: { termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion },
      })
      .then((result): RegisterStepResult => {
        if (directRun?.promise !== promise) {
          return { kind: 'stale' };
        }
        directRun = undefined;
        if (result.kind === 'stale') {
          return { kind: 'stale' };
        }
        if (result.kind === 'ok') {
          wipe();
          return { kind: 'ok', value: result.value };
        }
        return {
          kind: 'failure',
          where: 'register',
          code: result.code,
          unresolved: result.unresolved,
          ...(result.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: result.retryAfterSeconds }),
        };
      });
    directRun = { form: kept, promise };
    return promise;
  }

  function begin(form: RegisterForm): Promise<AuthResult<OtpIssued>> {
    const phone = form.phone.trim();
    if (beginRun?.phone === phone && state === undefined) {
      return beginRun.promise;
    }
    auth.resetRegisterFlow();
    wipe();
    const promise = auth.requestRegisterOtp({ phone }).then((result): AuthResult<OtpIssued> => {
      if (beginRun?.promise !== promise) {
        return { kind: 'stale' };
      }
      beginRun = undefined;
      if (result.kind === 'ok') {
        state = { form: { fullName: form.fullName, phone, password: form.password }, challenge: result.value, proof: undefined, stage: 'otp', failure: undefined, busy: false };
        flows.start(REGISTER_FLOW, { phone });
      }
      return result;
    });
    beginRun = { phone, promise };
    return promise;
  }

  async function register(current: State): Promise<RegisterStepResult> {
    if (current.proof === undefined) {
      return { kind: 'failure', where: 'register', code: 'UNKNOWN', unresolved: false };
    }
    current.busy = true;
    const result = await auth.register({
      phone: current.form.phone,
      password: current.form.password,
      verificationToken: current.proof,
      fullName: current.form.fullName,
      consent: { termsVersion: consent.termsVersion, privacyVersion: consent.privacyVersion },
    });
    if (state !== current) {
      return { kind: 'stale' };
    }
    current.busy = false;
    if (result.kind === 'stale') {
      return { kind: 'stale' };
    }
    if (result.kind === 'ok') {
      wipe();
      return { kind: 'ok', value: result.value };
    }
    if (!result.unresolved) {
      current.stage = 'failed';
      current.failure = result.code;
      current.proof = undefined;
    }
    return { kind: 'failure', where: 'register', code: result.code, unresolved: result.unresolved, ...(result.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: result.retryAfterSeconds }) };
  }

  async function verify(code: string): Promise<RegisterStepResult> {
    const current = state;
    if (current === undefined) {
      return { kind: 'stale' };
    }
    if (current.busy || current.stage !== 'otp') {
      return IN_PROGRESS_RESULT;
    }
    current.busy = true;
    const challenge = current.challenge;
    const result = await auth.verifyRegisterOtp({ verificationId: challenge.verificationId, code });
    if (state !== current || current.challenge !== challenge) {
      return { kind: 'stale' };
    }
    if (result.kind === 'stale') {
      current.busy = false;
      return { kind: 'stale' };
    }
    if (result.kind === 'failure') {
      current.busy = false;
      return { kind: 'failure', where: 'verify', code: result.code, unresolved: false, ...(result.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: result.retryAfterSeconds }) };
    }
    current.proof = result.value.verificationToken;
    current.stage = 'register';
    return register(current);
  }

  async function retryRegister(): Promise<RegisterStepResult> {
    const current = state;
    if (current === undefined) {
      return { kind: 'stale' };
    }
    if (current.busy || current.stage !== 'register') {
      return IN_PROGRESS_RESULT;
    }
    return register(current);
  }

  async function resend(): Promise<AuthResult<OtpIssued>> {
    const current = state;
    if (current === undefined) {
      return { kind: 'stale' };
    }
    if (current.busy || current.stage !== 'otp') {
      return { kind: 'failure', code: 'IN_PROGRESS', unresolved: false };
    }
    current.busy = true;
    const result = await auth.requestRegisterOtp({ phone: current.form.phone });
    if (state !== current) {
      return { kind: 'stale' };
    }
    current.busy = false;
    if (result.kind === 'ok') {
      current.challenge = result.value;
    } else if (result.kind === 'failure' && result.code === 'RATE_LIMITED' && result.retryAfterSeconds !== undefined) {
      current.challenge = { ...current.challenge, resendAtMs: Math.max(current.challenge.resendAtMs, deadlineAfter(now(), result.retryAfterSeconds)) };
    }
    return result;
  }

  return { consent, loadMode, mode: () => serverMode, registerDirect, begin, view, verify, retryRegister, resend, cancel };
}
