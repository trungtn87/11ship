import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { parseBusinessDiscordConfig, isBusinessDiscordWebhook, BUSINESS_DISCORD_WEBHOOK_ENV } from '../config/business-discord-config';
import { isValidDiscordWebhook } from '../ops/ops-settings-service';
import { DiscordResult, FetchDiscordClient } from '../ops/ops-discord';
import { buildBusinessNotice, BusinessDiscordNotifier } from './business-discord-notifier';
import { BusinessPushService } from './business-push-service';
import { AppConfig } from '../config/app-config';
import { TransactionManager } from '../transaction/transaction-manager';
import { DriverRepository } from '../driver/driver-repository';

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const REQUEST = '6f1d2c3a-1111-4222-8333-944455556666';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('BUSINESS_DISCORD_WEBHOOK_URL parsing', () => {
  it('is off when unset or blank, without any error', () => {
    expect(parseBusinessDiscordConfig({})).toEqual({ ok: true, config: undefined });
    expect(parseBusinessDiscordConfig({ [BUSINESS_DISCORD_WEBHOOK_ENV]: '   ' })).toEqual({ ok: true, config: undefined });
  });

  it('accepts a Discord webhook (discord.com and discordapp.com) and trims it', () => {
    expect(parseBusinessDiscordConfig({ [BUSINESS_DISCORD_WEBHOOK_ENV]: ` ${HOOK} ` })).toEqual({ ok: true, config: { webhookUrl: HOOK } });
    const legacy = HOOK.replace('discord.com', 'discordapp.com');
    expect(parseBusinessDiscordConfig({ [BUSINESS_DISCORD_WEBHOOK_ENV]: legacy }).ok).toBe(true);
  });

  it.each([
    'http://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'https://example.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    `${HOOK}?wait=true`,
    'https://discord.com/api/webhooks/abc/short',
    'not a url',
  ])('refuses start with the variable name only when the value is not a Discord webhook (%s)', (value) => {
    const result = parseBusinessDiscordConfig({ [BUSINESS_DISCORD_WEBHOOK_ENV]: value });
    expect(result).toEqual({ ok: false, invalid: [BUSINESS_DISCORD_WEBHOOK_ENV] });
    expect(JSON.stringify(result)).not.toContain(value);
  });

  it('agrees with the M13 webhook rule on every sample', () => {
    for (const sample of [HOOK, HOOK.replace('discord.com', 'discordapp.com'), `${HOOK}?x=1`, 'https://discord.com/api/webhooks/1/x', 'https://evil.test' + HOOK.slice(HOOK.indexOf('/api'))]) {
      expect(isBusinessDiscordWebhook(sample)).toBe(isValidDiscordWebhook(sample));
    }
  });
});

describe('Discord notice content', () => {
  const now = new Date('2026-11-29T03:00:00Z');

  it('names the kind, the displayed code, the amount and the chat link, and nothing else', () => {
    const body = buildBusinessNotice({ kind: 'TOPUP', code: 'SH000002', amountVnd: '500000', link: `https://admin.example.test/business/chat?request=${REQUEST}`, environment: 'production', now });
    const embed = body.embeds[0]!;
    expect(embed.title).toBe('Có cập nhật mới ở Trao đổi tài chính');
    expect(embed.description).toBe('Nạp ví SH000002');
    expect(embed.fields.map((f) => f.name)).toEqual(['Số tiền yêu cầu', 'Mở trao đổi']);
    expect(embed.fields[1]!.value).toBe(`https://admin.example.test/business/chat?request=${REQUEST}`);
    expect(body.allowed_mentions.parse).toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/balance|số dư|tin nhắn|body/i);
  });

  it('uses the shop label and a short request reference for a shop payment, and names the path when no origin is configured', () => {
    const body = buildBusinessNotice({ kind: 'SHOP_PAYMENT', code: REQUEST.slice(0, 8).toUpperCase(), amountVnd: '1200000', link: undefined, environment: 'test', now });
    expect(body.embeds[0]!.description).toBe('Thanh toán quán 6F1D2C3A');
    expect(body.embeds[0]!.fields[1]!.value).toBe('Web Admin → Business → Trao đổi tài chính');
  });
});

function fakeTransactions(handler: (sql: string, values: unknown[]) => { rows: unknown[]; rowCount?: number }) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const context = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return handler(sql, values);
    },
  };
  const tx = { withTransaction: async (fn: (c: unknown) => Promise<unknown>) => fn(context) } as unknown as TransactionManager;
  return { tx, calls };
}

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({ appEnv: 'test', businessDiscord: { webhookUrl: HOOK }, ops: { adminBaseUrl: 'https://admin.example.test' }, ...overrides }) as unknown as AppConfig;

const job = (sequence: string, request = REQUEST, attempts = 1) => ({ sequence_no: sequence, request_id: request, attempts });
const OWNER = '0a1b2c3d-1111-4222-8333-944455550000';
const requestRow = (kind = 'TOPUP') => ({ request_id: REQUEST, kind, amount_requested_vnd: '500000', owner_user_id: OWNER });
const drivers = { codesForUsers: async () => new Map([[OWNER, 'SH000002']]) } as unknown as DriverRepository;
const newNotifier = (tx: TransactionManager, cfg: AppConfig) => new BusinessDiscordNotifier(tx, cfg, drivers);

function handlerFor(jobs: unknown[], requests: unknown[] = [requestRow()]) {
  return (sql: string) => {
    if (sql.includes('WITH due')) return { rows: jobs };
    if (sql.includes('FROM app.business_finance_requests r')) return { rows: requests };
    return { rows: [], rowCount: 1 };
  };
}

describe('BusinessDiscordNotifier', () => {
  it('is a no-op that closes pending notices as SKIPPED when the webhook is not configured', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post');
    const { tx, calls } = fakeTransactions(() => ({ rows: [] }));
    await newNotifier(tx, config({ businessDiscord: undefined })).runOnce();
    expect(post).not.toHaveBeenCalled();
    expect(calls.some((c) => c.sql.includes("SET state='SKIPPED'"))).toBe(true);
    expect(calls.some((c) => c.sql.includes('WITH due'))).toBe(false);
  });

  it('sends one message for several jobs of the same request and marks each one SENT', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { tx, calls } = fakeTransactions(handlerFor([job('10'), job('11')]));
    await newNotifier(tx, config()).runOnce();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toBe(HOOK);
    const sent = calls.filter((c) => c.sql.includes('SET state=$3') && c.values[2] === 'SENT');
    expect(sent.map((c) => c.values[0])).toEqual(['10', '11']);
  });

  it('keeps a transient failure pending with a bounded retry, and never throws', async () => {
    jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: false, status: 503, code: 'HTTP_503', permanent: false });
    const { tx, calls } = fakeTransactions(handlerFor([job('20', REQUEST, 1)]));
    await expect(newNotifier(tx, config()).runOnce()).resolves.toBeUndefined();
    const settle = calls.find((c) => c.sql.includes('SET state=$3'))!;
    expect(settle.values.slice(2, 5)).toEqual(['PENDING', 60, true]);
  });

  it('gives up after the last attempt, and immediately on a permanent refusal', async () => {
    const spy = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: false, status: 503, code: 'HTTP_503', permanent: false });
    const last = fakeTransactions(handlerFor([job('21', REQUEST, 3)]));
    await newNotifier(last.tx, config()).runOnce();
    expect(last.calls.find((c) => c.sql.includes('SET state=$3'))!.values[2]).toBe('FAILED');

    spy.mockResolvedValue({ ok: false, status: 404, code: 'HTTP_404', permanent: true });
    const refused = fakeTransactions(handlerFor([job('22', REQUEST, 1)]));
    await newNotifier(refused.tx, config()).runOnce();
    expect(refused.calls.find((c) => c.sql.includes('SET state=$3'))!.values[2]).toBe('FAILED');
  });

  it('stops the run on a rate limit and returns the jobs without spending an attempt', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: false, status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 7, permanent: false });
    const other = '7f1d2c3a-1111-4222-8333-944455557777';
    const { tx, calls } = fakeTransactions(handlerFor([job('30', REQUEST, 1), job('31', other, 1)], [requestRow(), { ...requestRow(), request_id: other }]));
    await newNotifier(tx, config()).runOnce();
    expect(post).toHaveBeenCalledTimes(1);
    const settles = calls.filter((c) => c.sql.includes('SET state=$3'));
    expect(settles.every((c) => c.values[2] === 'PENDING' && c.values[3] === 7 && c.values[4] === false)).toBe(true);
  });

  it('treats a thrown client error as a transient failure and keeps the other notices going', async () => {
    jest.spyOn(FetchDiscordClient.prototype, 'post').mockRejectedValue(new Error('socket hang up'));
    const { tx, calls } = fakeTransactions(handlerFor([job('40')]));
    await expect(newNotifier(tx, config()).runOnce()).resolves.toBeUndefined();
    expect(calls.find((c) => c.sql.includes('SET state=$3'))!.values[2]).toBe('PENDING');
  });
});

describe('BusinessPushService tick with the Discord notice', () => {
  function pushService(discord: { runOnce: () => Promise<void> } | undefined) {
    const tx = { withTransaction: async (fn: (c: unknown) => Promise<unknown>) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) } as unknown as TransactionManager;
    return new BusinessPushService(tx, {} as never, {} as never, config({ businessPush: undefined }), discord as BusinessDiscordNotifier | undefined);
  }

  it('still completes when the Discord notice fails, and clears its guard for the next tick', async () => {
    const runOnce = jest.fn(async () => {
      throw new Error('discord down');
    });
    const service = pushService({ runOnce });
    await expect(service.tick()).resolves.toBeUndefined();
    await expect(service.tick()).resolves.toBeUndefined();
    expect(runOnce).toHaveBeenCalledTimes(2);
  });

  it('runs the Discord notice without VAPID configured (independent of Web Push)', async () => {
    const runOnce = jest.fn(async () => undefined);
    await pushService({ runOnce }).tick();
    expect(runOnce).toHaveBeenCalledTimes(1);
  });
});
