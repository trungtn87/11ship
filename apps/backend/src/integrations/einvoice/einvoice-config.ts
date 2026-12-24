export const EINVOICE_SANDBOX_URL = 'https://einvoice-api-sandbox.sepay.vn';
export const EINVOICE_PRODUCTION_URL = 'https://einvoice-api.sepay.vn';
const TAX_RATES: readonly number[] = [-2, -1, 0, 5, 8, 10];

export interface EinvoiceConfig {
  readonly enabledFromIso: string;
  readonly baseUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly providerAccountId: string;
  readonly templateCode: string;
  readonly series: string;
  readonly taxRate: number;
}

export type EinvoiceConfigResult =
  | { readonly kind: 'OFF' }
  | { readonly kind: 'MISCONFIGURED'; readonly reason: string }
  | { readonly kind: 'ON'; readonly config: EinvoiceConfig };

export function readEinvoiceConfig(env: NodeJS.ProcessEnv): EinvoiceConfigResult {
  const value = (name: string, fallback = ''): string => (env[name] ?? '').trim() || fallback;
  const enabledFrom = value('EINVOICE_ENABLED_FROM');
  if (enabledFrom === '') {
    return { kind: 'OFF' };
  }
  const enabledFromMs = Date.parse(enabledFrom);
  if (Number.isNaN(enabledFromMs)) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_ENABLED_FROM' };
  }
  const baseUrl = value('EINVOICE_BASE_URL', EINVOICE_SANDBOX_URL);
  if (baseUrl !== EINVOICE_SANDBOX_URL && baseUrl !== EINVOICE_PRODUCTION_URL) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_BASE_URL' };
  }
  const taxRate = Number(value('EINVOICE_TAX_RATE', '10'));
  if (!TAX_RATES.includes(taxRate)) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_TAX_RATE' };
  }
  for (const name of ['EINVOICE_CLIENT_ID', 'EINVOICE_CLIENT_SECRET', 'EINVOICE_PROVIDER_ACCOUNT_ID', 'EINVOICE_SERIES']) {
    if (value(name) === '') {
      return { kind: 'MISCONFIGURED', reason: name };
    }
  }
  return {
    kind: 'ON',
    config: {
      enabledFromIso: new Date(enabledFromMs).toISOString(),
      baseUrl,
      clientId: value('EINVOICE_CLIENT_ID'),
      clientSecret: value('EINVOICE_CLIENT_SECRET'),
      providerAccountId: value('EINVOICE_PROVIDER_ACCOUNT_ID'),
      templateCode: value('EINVOICE_TEMPLATE_CODE', '1'),
      series: value('EINVOICE_SERIES'),
      taxRate,
    },
  };
}
