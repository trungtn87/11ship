import { isLocalWebMode } from './client-auth-config';

export const ACCOUNT_RECOVERY_MODE_ENV = 'ACCOUNT_RECOVERY_MODE';

export type AccountRecoveryMode = 'UNAVAILABLE' | 'DISABLED_TEST' | 'SMS_OTP';

export type AccountRecoveryModeResult =
  | { readonly ok: true; readonly mode: AccountRecoveryMode }
  | { readonly ok: false; readonly invalid: readonly string[] };

export interface AccountRecoveryModeInput {
  readonly appEnv: string | undefined;
  readonly host: string;
  readonly modeRaw: string | undefined;
  readonly smsGatewayEnabled?: boolean;
}

export function parseAccountRecoveryMode(input: AccountRecoveryModeInput): AccountRecoveryModeResult {
  if (input.modeRaw === undefined || input.modeRaw === 'UNAVAILABLE') {
    return { ok: true, mode: 'UNAVAILABLE' };
  }
  if (input.modeRaw === 'SMS_OTP') {
    return input.smsGatewayEnabled === true
      ? { ok: true, mode: 'SMS_OTP' }
      : { ok: false, invalid: [ACCOUNT_RECOVERY_MODE_ENV] };
  }
  if (input.modeRaw !== 'DISABLED_TEST') {
    return { ok: false, invalid: [ACCOUNT_RECOVERY_MODE_ENV] };
  }
  if (input.appEnv === undefined) {
    return { ok: true, mode: 'UNAVAILABLE' };
  }
  if (!isLocalWebMode(input.appEnv, input.host)) {
    return { ok: false, invalid: [ACCOUNT_RECOVERY_MODE_ENV] };
  }
  return { ok: true, mode: 'DISABLED_TEST' };
}
