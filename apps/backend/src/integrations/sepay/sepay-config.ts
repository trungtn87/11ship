export const SEPAY_TRANSFER_PREFIX = 'NAP';
export const SEPAY_BANK_ID = 'MB';

export interface SepayConfig {
  readonly webhookSecret: string | null;
  readonly apiKey: string | null;
  readonly autoTopupEnabled: boolean;
  readonly autoCreditReady: boolean;
  readonly holdReason: 'AUTO_TOPUP_DISABLED' | 'AUTO_TOPUP_NOT_CONFIGURED';
  readonly misconfiguration: string | null;
}

export function readSepayConfig(env: NodeJS.ProcessEnv): SepayConfig {
  const secret = (env.SEPAY_WEBHOOK_SECRET ?? '').trim();
  const apiKey = (env.SEPAY_API_KEY ?? '').trim();
  const prefix = (env.SEPAY_TRANSFER_PREFIX ?? SEPAY_TRANSFER_PREFIX).trim();
  const autoTopupEnabled = env.SEPAY_AUTO_TOPUP_ENABLED === 'true';
  const autoCreditReady = autoTopupEnabled && secret.length > 0 && apiKey.length > 0;
  return {
    webhookSecret: secret.length > 0 ? secret : null,
    apiKey: apiKey.length > 0 ? apiKey : null,
    autoTopupEnabled,
    autoCreditReady,
    holdReason: autoTopupEnabled ? 'AUTO_TOPUP_NOT_CONFIGURED' : 'AUTO_TOPUP_DISABLED',
    misconfiguration: prefix === SEPAY_TRANSFER_PREFIX ? null : 'SEPAY_TRANSFER_PREFIX must be NAP',
  };
}
