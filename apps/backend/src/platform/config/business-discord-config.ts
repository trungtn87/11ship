import { DISCORD_WEBHOOK_HOSTS } from '../../admin/ops/ops-constants';

// Optional one-way Discord notice of the business finance conversation. Unset or empty = off (no error). Set = must be a Discord webhook URL,
// same rule as the M13 webhook (ops-settings-service isValidDiscordWebhook; kept here as a copy so config does not import the ops service graph).
// The value is never logged, returned in a response or reported by name beyond the invalid-flag list.
export const BUSINESS_DISCORD_WEBHOOK_ENV = 'BUSINESS_DISCORD_WEBHOOK_URL';

export interface BusinessDiscordConfig {
  readonly webhookUrl: string;
}

export function isBusinessDiscordWebhook(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length < 40 || raw.length > 220) {
    return false;
  }
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'https:' &&
      DISCORD_WEBHOOK_HOSTS.includes(url.hostname) &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      /^\/api\/(?:v\d+\/)?webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function parseBusinessDiscordConfig(
  env: Readonly<Record<string, string | undefined>>,
): { ok: true; config: BusinessDiscordConfig | undefined } | { ok: false; invalid: string[] } {
  const raw = env[BUSINESS_DISCORD_WEBHOOK_ENV];
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, config: undefined };
  }
  const value = raw.trim();
  if (!isBusinessDiscordWebhook(value)) {
    return { ok: false, invalid: [BUSINESS_DISCORD_WEBHOOK_ENV] };
  }
  return { ok: true, config: { webhookUrl: value } };
}
