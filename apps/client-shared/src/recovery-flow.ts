import { AuthClient, AuthResult } from './auth/client.js';
import { RecoveryMode } from './auth/contract.js';
import { FailureCode } from './states.js';

export type RecoveryStepResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'failure'; readonly code: FailureCode; readonly retryAfterSeconds?: number; readonly unresolved: boolean }
  | { readonly kind: 'stale' };

export interface RecoveryController {
  loadMode(): Promise<AuthResult<RecoveryMode>>;
  mode(): RecoveryMode | undefined;
  reset(form: { readonly phone: string; readonly password: string }): Promise<RecoveryStepResult>;
  cancel(): void;
}

export function createRecoveryController(options: { readonly auth: AuthClient }): RecoveryController {
  const { auth } = options;
  let serverMode: RecoveryMode | undefined;
  let modeRun: Promise<AuthResult<RecoveryMode>> | undefined;

  function loadMode(): Promise<AuthResult<RecoveryMode>> {
    if (modeRun !== undefined) {
      return modeRun;
    }
    const run: Promise<AuthResult<RecoveryMode>> = auth.recoveryConfig().then((result) => {
      if (modeRun === run) {
        modeRun = undefined;
      }
      serverMode = result.kind === 'ok' ? result.value : undefined;
      return result;
    });
    modeRun = run;
    return run;
  }

  async function reset(form: { readonly phone: string; readonly password: string }): Promise<RecoveryStepResult> {
    if (serverMode !== 'DISABLED_TEST') {
      return { kind: 'failure', code: 'UNKNOWN', unresolved: false };
    }
    const result = await auth.resetPasswordTest({ phone: form.phone.trim(), password: form.password });
    if (result.kind === 'stale') {
      return { kind: 'stale' };
    }
    if (result.kind === 'ok') {
      return { kind: 'ok' };
    }
    return { kind: 'failure', code: result.code, unresolved: result.unresolved, ...(result.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: result.retryAfterSeconds }) };
  }

  return { loadMode, mode: () => serverMode, reset, cancel: () => auth.cancelPasswordReset() };
}
