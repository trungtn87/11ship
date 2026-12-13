
export const PUSH_FCM_PROJECT_ID_ENV = 'PUSH_FCM_PROJECT_ID';
export const PUSH_FCM_SERVICE_ACCOUNT_FILE_ENV = 'PUSH_FCM_SERVICE_ACCOUNT_FILE';
export const PUSH_FCM_API_ORIGIN_ENV = 'PUSH_FCM_API_ORIGIN';

export interface PushConfig {
  readonly projectId: string;
  readonly serviceAccountFile: string;
  readonly apiOrigin: string;
}

export type PushConfigResult = { readonly ok: true; readonly config: PushConfig | undefined } | { readonly ok: false; readonly invalid: readonly string[] };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const DEFAULT_ORIGIN = 'https://fcm.googleapis.com';

export function parsePushConfig(input: { readonly env: Readonly<Record<string, string | undefined>>; readonly appEnv: string }): PushConfigResult {
  const project = input.env[PUSH_FCM_PROJECT_ID_ENV];
  const file = input.env[PUSH_FCM_SERVICE_ACCOUNT_FILE_ENV];
  const originRaw = input.env[PUSH_FCM_API_ORIGIN_ENV];
  const projectSet = project !== undefined && project !== '';
  const fileSet = file !== undefined && file !== '';
  const invalid: string[] = [];

  let origin = DEFAULT_ORIGIN;
  if (originRaw !== undefined && originRaw !== '') {
    let parsed: string | undefined;
    try {
      const url = new URL(originRaw);
      const local = LOOPBACK.has(url.hostname);
      const schemeOk = url.protocol === 'https:' || (url.protocol === 'http:' && local && (input.appEnv === 'development' || input.appEnv === 'test'));
      const bare = url.username === '' && url.password === '' && (url.pathname === '/' || url.pathname === '') && url.search === '' && url.hash === '';
      parsed = schemeOk && bare ? url.origin : undefined;
    } catch {
      parsed = undefined;
    }
    if (parsed === undefined) {
      invalid.push(PUSH_FCM_API_ORIGIN_ENV);
    } else {
      origin = parsed;
    }
  }

  if (!projectSet && !fileSet) {
    return invalid.length === 0 ? { ok: true, config: undefined } : { ok: false, invalid };
  }
  if (!projectSet || !/^[a-z][a-z0-9-]{3,62}$/.test(project)) {
    invalid.push(PUSH_FCM_PROJECT_ID_ENV);
  }
  if (!fileSet || !/^\/[^\0\r\n]{1,500}$/.test(file) || file.includes('..')) {
    invalid.push(PUSH_FCM_SERVICE_ACCOUNT_FILE_ENV);
  }
  if (invalid.length > 0 || project === undefined || file === undefined) {
    return { ok: false, invalid };
  }
  return { ok: true, config: { projectId: project, serviceAccountFile: file, apiOrigin: origin } };
}
