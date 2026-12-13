
export const ADMIN_WEB_STAGING_ENABLED_VARIABLE = 'ADMIN_WEB_STAGING_ENABLED';

export interface AdminWebHostingConfig {
  readonly enabled: true;
}

export type AdminWebHostingParse =
  | { readonly ok: true; readonly config: AdminWebHostingConfig | undefined }
  | { readonly ok: false; readonly invalid: readonly string[] };

export function parseAdminWebHosting(input: {
  readonly appEnv: string | undefined;
  readonly enabledRaw: string | undefined;
  readonly adminAuthEnabled: boolean;
}): AdminWebHostingParse {
  const { appEnv, enabledRaw, adminAuthEnabled } = input;
  if (enabledRaw === undefined || enabledRaw === 'false') {
    return { ok: true, config: undefined };
  }
  if (enabledRaw !== 'true') {
    return { ok: false, invalid: [ADMIN_WEB_STAGING_ENABLED_VARIABLE] };
  }
  if ((appEnv !== 'staging' && appEnv !== 'production') || !adminAuthEnabled) {
    return { ok: false, invalid: [ADMIN_WEB_STAGING_ENABLED_VARIABLE] };
  }
  return { ok: true, config: { enabled: true } };
}
