import { isLoopbackHost } from '../../integrations/test-sms/test-sms-config';
import { isProductionOnLoopback } from './client-auth-config';

export const ADMIN_USER_ACCOUNT_MUTATIONS_ENABLED_VARIABLE = 'ADMIN_USER_ACCOUNT_MUTATIONS_ENABLED';

export interface AdminUserAccountMutationsConfig {
  readonly enabled: true;
}

export type AdminUserAccountMutationsParse =
  | { readonly ok: true; readonly config: AdminUserAccountMutationsConfig | undefined }
  | { readonly ok: false; readonly invalid: readonly string[] };

export function parseAdminUserAccountMutations(input: {
  readonly appEnv: string | undefined;
  readonly host: string;
  readonly enabledRaw: string | undefined;
  readonly adminAuthEnabled: boolean;
}): AdminUserAccountMutationsParse {
  const { appEnv, host, enabledRaw, adminAuthEnabled } = input;
  if (enabledRaw === undefined || enabledRaw === 'false') {
    return { ok: true, config: undefined };
  }
  if (enabledRaw !== 'true') {
    return { ok: false, invalid: [ADMIN_USER_ACCOUNT_MUTATIONS_ENABLED_VARIABLE] };
  }
  const local = ((appEnv === 'development' || appEnv === 'test') && isLoopbackHost(host)) || (appEnv !== undefined && isProductionOnLoopback(appEnv, host));
  if (!local || !adminAuthEnabled) {
    return { ok: false, invalid: [ADMIN_USER_ACCOUNT_MUTATIONS_ENABLED_VARIABLE] };
  }
  return { ok: true, config: { enabled: true } };
}
