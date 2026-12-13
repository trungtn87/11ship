
export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface TestInboxConfig {
  readonly register: boolean;
  readonly activation: boolean;
}

export type TestInboxConfigResult =
  | { readonly ok: true; readonly config: TestInboxConfig | undefined }
  | { readonly ok: false; readonly invalid: readonly string[] };

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

function databaseHostIsLoopback(databaseUrl: string | undefined): boolean {
  if (databaseUrl === undefined) {
    return false;
  }
  try {
    return isLoopbackHost(new URL(databaseUrl).hostname);
  } catch {
    return false;
  }
}

export interface TestInboxConfigInput {
  readonly env: EnvSource;
  readonly appEnv: string | undefined;
  readonly host: string;
  readonly databaseUrl: string | undefined;
  readonly activationEnabled: boolean;
}

export function loadTestInboxConfig(input: TestInboxConfigInput): TestInboxConfigResult {
  const invalid: string[] = [];
  const rawProvider = input.env.OTP_PROVIDER;
  let register = false;
  if (rawProvider !== undefined) {
    if (rawProvider === 'TEST_INBOX') {
      register = true;
    } else {
      invalid.push('OTP_PROVIDER');
    }
  }
  const activationSelected = input.env.ADMIN_ACTIVATION_OTP_MODE === 'TEST_INBOX';
  const selected = register || activationSelected;
  if (!selected) {
    return invalid.length > 0 ? { ok: false, invalid } : { ok: true, config: undefined };
  }

  const localEnvironment = input.appEnv === 'development' || input.appEnv === 'test';
  if (!localEnvironment) {
    if (input.appEnv !== undefined) {
      if (register) {
        invalid.push('OTP_PROVIDER');
      }
      if (activationSelected) {
        invalid.push('ADMIN_ACTIVATION_OTP_MODE');
      }
    }
    return { ok: false, invalid };
  }

  const activationActive = activationSelected && input.activationEnabled;
  const active = register || activationActive;
  if (!active) {
    return invalid.length > 0 ? { ok: false, invalid } : { ok: true, config: undefined };
  }

  if (!isLoopbackHost(input.host)) {
    invalid.push('HOST');
  }
  if (!databaseHostIsLoopback(input.databaseUrl)) {
    invalid.push('DATABASE_URL');
  }
  if (invalid.length > 0) {
    if (register) {
      invalid.push('OTP_PROVIDER');
    }
    if (activationActive) {
      invalid.push('ADMIN_ACTIVATION_OTP_MODE');
    }
    return { ok: false, invalid };
  }
  return { ok: true, config: { register, activation: activationActive } };
}
