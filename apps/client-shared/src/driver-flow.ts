import { AuthClient, AuthResult, DriverSubmitInput, DriverView } from './auth/client.js';
import { FailureCode } from './states.js';

export type FailedStep = { readonly kind: 'failure'; readonly code: FailureCode; readonly retryAfterSeconds?: number; readonly unresolved: boolean };
export type DriverStep = { readonly kind: 'ok' } | FailedStep | { readonly kind: 'stale' };
export type DriverSubmitStep = { readonly kind: 'ok'; readonly identityRefreshed: boolean; readonly profileRead: boolean } | FailedStep | { readonly kind: 'stale' };

export interface DriverState {
  readonly loaded: boolean;
  readonly profile: DriverView | null;
}

export interface DriverController {
  state(): DriverState;
  load(options?: { readonly force?: boolean }): Promise<DriverStep>;
  submit(input: DriverSubmitInput): Promise<DriverSubmitStep>;
  discard(): void;
  reset(): void;
}

const failed = (answer: Extract<AuthResult<unknown>, { kind: 'failure' }>): FailedStep =>
  answer.retryAfterSeconds === undefined ? { kind: 'failure', code: answer.code, unresolved: answer.unresolved } : { kind: 'failure', code: answer.code, unresolved: answer.unresolved, retryAfterSeconds: answer.retryAfterSeconds };

export function createDriverController(options: { readonly auth: AuthClient }): DriverController {
  const { auth } = options;
  let epoch = 0;
  let loaded = false;
  let profile: DriverView | null = null;
  let loadRun: Promise<DriverStep> | undefined;

  const reset = (): void => {
    epoch += 1;
    loaded = false;
    profile = null;
    loadRun = undefined;
  };

  let owner = auth.session.identity()?.userId;
  auth.session.subscribe(() => {
    const now = auth.session.identity()?.userId;
    if (now !== owner) {
      owner = now;
      reset();
    }
  });

  function load(loadOptions: { readonly force?: boolean } = {}): Promise<DriverStep> {
    if (loaded && loadOptions.force !== true) {
      return Promise.resolve({ kind: 'ok' });
    }
    if (loadRun !== undefined) {
      return loadRun;
    }
    const mine = epoch;
    const run: Promise<DriverStep> = (async (): Promise<DriverStep> => {
      const answer = await auth.readDriver();
      if (mine !== epoch || answer.kind === 'stale') {
        return { kind: 'stale' };
      }
      if (answer.kind === 'failure') {
        return failed(answer);
      }
      profile = answer.value;
      loaded = true;
      return { kind: 'ok' };
    })().finally(() => {
      if (loadRun === run) {
        loadRun = undefined;
      }
    });
    loadRun = run;
    return run;
  }

  async function submit(input: DriverSubmitInput): Promise<DriverSubmitStep> {
    if (loaded && profile !== null) {
      return { kind: 'failure', code: 'DRIVER_EXISTS', unresolved: false };
    }
    const mine = epoch;
    const answer = await auth.submitDriver(input);
    if (mine !== epoch || answer.kind === 'stale') {
      return { kind: 'stale' };
    }
    if (answer.kind === 'failure') {
      if (answer.code === 'DRIVER_EXISTS') {
        await load({ force: true });
      }
      return failed(answer);
    }
    const me = await auth.me();
    if (mine !== epoch || me.kind === 'stale') {
      return { kind: 'stale' };
    }
    const read = await load({ force: true });
    if (read.kind === 'stale') {
      return { kind: 'stale' };
    }
    return { kind: 'ok', identityRefreshed: me.kind === 'ok', profileRead: read.kind === 'ok' };
  }

  return {
    state: () => ({ loaded, profile }),
    load,
    submit,
    discard: reset,
    reset,
  };
}
