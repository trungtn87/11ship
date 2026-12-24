export const EINVOICE_SANDBOX_URL = 'https://einvoice-api-sandbox.sepay.vn';
export const EINVOICE_PRODUCTION_URL = 'https://einvoice-api.sepay.vn';
const TAX_RATES: readonly number[] = [-2, -1, 0, 5, 8, 10];

const TEMPLATE_CODES: readonly string[] = ['1', '2'];
const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

export type EinvoiceEnvironment = 'SANDBOX' | 'PRODUCTION';

export interface EinvoiceConfig {
  readonly environment: EinvoiceEnvironment;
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
  const enabledFromMs = parseInstant(enabledFrom);
  if (enabledFromMs === null) {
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
  const templateCode = value('EINVOICE_TEMPLATE_CODE', '1');
  if (!TEMPLATE_CODES.includes(templateCode)) {
    return { kind: 'MISCONFIGURED', reason: 'EINVOICE_TEMPLATE_CODE' };
  }
  for (const name of ['EINVOICE_CLIENT_ID', 'EINVOICE_CLIENT_SECRET', 'EINVOICE_PROVIDER_ACCOUNT_ID', 'EINVOICE_SERIES']) {
    if (value(name) === '') {
      return { kind: 'MISCONFIGURED', reason: name };
    }
  }
  return {
    kind: 'ON',
    config: {
      environment: baseUrl === EINVOICE_PRODUCTION_URL ? 'PRODUCTION' : 'SANDBOX',
      enabledFromIso: new Date(enabledFromMs).toISOString(),
      baseUrl,
      clientId: value('EINVOICE_CLIENT_ID'),
      clientSecret: value('EINVOICE_CLIENT_SECRET'),
      providerAccountId: value('EINVOICE_PROVIDER_ACCOUNT_ID'),
      templateCode,
      series: value('EINVOICE_SERIES'),
      taxRate,
    },
  };
}

function parseInstant(value: string): number | null {
  const day = ISO_INSTANT.exec(value)?.[1];
  if (day === undefined) {
    return null;
  }
  const midnight = new Date(`${day}T00:00:00Z`);
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) || Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day ? null : parsed;
}
