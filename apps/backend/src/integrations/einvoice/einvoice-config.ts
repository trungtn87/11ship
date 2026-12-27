export const EINVOICE_SANDBOX_URL = 'https://einvoice-api-sandbox.sepay.vn';
export const EINVOICE_PRODUCTION_URL = 'https://einvoice-api.sepay.vn';
const TAX_RATES: readonly number[] = [-2, -1, 0, 5, 8, 10];

const TEMPLATE_CODES: readonly string[] = ['1', '2'];

export type EinvoiceEnvironment = 'SANDBOX' | 'PRODUCTION';

export interface EinvoiceConfig {
  readonly environment: EinvoiceEnvironment;
  readonly baseUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly providerAccountId: string;
  readonly templateCode: string;
  readonly taxRate: number;
}

export type EinvoiceConfigResult =
  | { readonly kind: 'MISCONFIGURED'; readonly reason: string }
  | { readonly kind: 'READY'; readonly config: EinvoiceConfig };

export function readEinvoiceConfig(env: NodeJS.ProcessEnv): EinvoiceConfigResult {
  const value = (name: string, fallback = ''): string => (env[name] ?? '').trim() || fallback;
  const baseUrl = value('EINVOICE_BASE_URL', EINVOICE_SANDBOX_URL);
  if (baseUrl !== EINVOICE_SANDBOX_URL && baseUrl !== EINVOICE_PRODUCTION_URL) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_BASE_URL' };
  }
  const taxRate = Number(value('EINVOICE_TAX_RATE', '10'));
  if (!TAX_RATES.includes(taxRate)) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_TAX_RATE' };
  }
  const templateCode = value('EINVOICE_TEMPLATE_CODE', '1');
  if (!TEMPLATE_CODES.includes(templateCode)) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_TEMPLATE_CODE' };
  }
  for (const name of ['EINVOICE_CLIENT_ID', 'EINVOICE_CLIENT_SECRET', 'EINVOICE_PROVIDER_ACCOUNT_ID']) {
    if (value(name) === '') {
      return { kind: 'MISCONFIGURED', reason: name };
    }
  }
  return {
    kind: 'READY',
    config: {
      environment: baseUrl === EINVOICE_PRODUCTION_URL ? 'PRODUCTION' : 'SANDBOX',
      baseUrl,
      clientId: value('EINVOICE_CLIENT_ID'),
      clientSecret: value('EINVOICE_CLIENT_SECRET'),
      providerAccountId: value('EINVOICE_PROVIDER_ACCOUNT_ID'),
      templateCode,
      taxRate,
    },
  };
}

export function einvoiceEnvironmentOf(env: NodeJS.ProcessEnv): EinvoiceEnvironment | null {
  const url = (env.EINVOICE_BASE_URL ?? '').trim();
  if (url === '' || url === EINVOICE_SANDBOX_URL) {
    return 'SANDBOX';
  }
  return url === EINVOICE_PRODUCTION_URL ? 'PRODUCTION' : null;
}
