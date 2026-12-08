import { DISCORD_WEBHOOK_HOSTS } from '../../admin/ops/ops-constants';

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
