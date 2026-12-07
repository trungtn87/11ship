import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { parseBusinessDiscordConfig, isBusinessDiscordWebhook, BUSINESS_DISCORD_WEBHOOK_ENV } from '../../platform/config/business-discord-config';
import { isValidDiscordWebhook } from '../ops/ops-settings-service';
import { DiscordResult, FetchDiscordClient } from '../ops/ops-discord';
import { buildBusinessNotice, BusinessDiscordNotifier, businessChatLink } from './business-discord-notifier';
import { BusinessPushService } from './business-push-service';
import { AppConfig } from '../../platform/config/app-config';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';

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

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({ appEnv: 'test', businessDiscord: { webhookUrl: HOOK }, ops: { adminBaseUrl: 'https://admin.example.test' }, ...overrides }) as unknown as AppConfig;

const OWNER = '0a1b2c3d-1111-4222-8333-944455550000';
const OTHER = '7f1d2c3a-1111-4222-8333-944455557777';
const MINUTE = 60_000;
const drivers = { codesForUsers: async () => new Map([[OWNER, 'SH000002']]) } as unknown as DriverRepository;

interface Row {
  seq: number;
  request: string;
  state: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  attempts: number;
  next: number;
  created: number;
  lease: string | null;
}

/** A small stateful stand-in for app.business_discord_jobs: it follows the SQL the notifier sends, with a controllable clock (ms). */
function queueDb(rows: Row[], options: { loseLease?: boolean } = {}) {
  const db = { now: 1_000_000_000_000, rows, claims: 0, reminders: 0 };
  const handle = (sql: string, values: unknown[]): { rows: unknown[]; rowCount: number } => {
    if (sql.includes('UPDATE app.business_finance_requests SET reminded_at')) {
      db.reminders += 1;
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('AND created_at<clock_timestamp()')) {
      for (const r of db.rows) if (r.state === 'PENDING' && r.created < db.now - 15 * MINUTE) r.state = 'SKIPPED';
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("SET state='SKIPPED' WHERE state='PENDING'")) {
      for (const r of db.rows) if (r.state === 'PENDING') r.state = 'SKIPPED';
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("SET state='FAILED'")) {
      for (const r of db.rows) if (r.state === 'PENDING' && r.attempts >= Number(values[0])) r.state = 'FAILED';
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('WITH first AS')) {
      db.claims += 1;
      const due = (r: Row) => r.state === 'PENDING' && r.next <= db.now && r.attempts < Number(values[1]);
      const first = db.rows.filter((r) => r.state === 'PENDING' && r.next <= db.now).sort((a, b) => a.seq - b.seq)[0];
      if (!first) return { rows: [], rowCount: 0 };
      const claimed = db.rows.filter((r) => r.request === first.request && due(r)).sort((a, b) => a.seq - b.seq);
      for (const r of claimed) {
        r.attempts += 1;
        r.next = db.now + Number(values[2]) * 1000;
        r.lease = String(values[0]);
      }
      return { rows: claimed.map((r) => ({ sequence_no: String(r.seq), request_id: r.request, attempts: r.attempts })), rowCount: claimed.length };
    }
    if (sql.includes('FROM app.business_finance_requests r WHERE')) {
      return { rows: [{ request_id: values[0], kind: 'TOPUP', amount_requested_vnd: '500000', owner_user_id: OWNER }], rowCount: 1 };
    }
    if (sql.includes('SELECT count(*)::int AS n FROM app.business_discord_jobs WHERE lease_token')) {
      const n = options.loseLease ? 0 : db.rows.filter((r) => r.lease === String(values[0]) && r.state === 'PENDING').length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (sql.includes('SET state=$3')) {
      const r = db.rows.find((x) => String(x.seq) === String(values[0]) && x.lease === values[1]);
      if (r) {
        r.state = values[2] as Row['state'];
        r.lease = null;
        r.next = db.now + Number(values[3]) * 1000;
      }
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  };
  const tx = {
    withTransaction: async (fn: (c: unknown) => Promise<unknown>) => fn({ query: async (sql: string, values: unknown[] = []) => handle(sql, values) }),
  } as unknown as TransactionManager;
  return { db, tx };
}

const job = (seq: number, request = REQUEST, extra: Partial<Row> = {}): Row => ({ seq, request, state: 'PENDING', attempts: 0, next: 0, created: 1_000_000_000_000, lease: null, ...extra });
const notifier = (tx: TransactionManager, cfg: AppConfig = config()) => new BusinessDiscordNotifier(tx, cfg, drivers);

describe('BusinessDiscordNotifier', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('when the channel is off, pending notices are closed as SKIPPED and nothing is posted', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post');
    const { db, tx } = queueDb([job(1)]);
    await notifier(tx, config({ businessDiscord: undefined })).runOnce();
    expect(post).not.toHaveBeenCalled();
    expect(db.rows[0]!.state).toBe('SKIPPED');
  });

  it('claims one request at a time: one POST per request, each under its own claim, both requests delivered', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { db, tx } = queueDb([job(1, REQUEST), job(2, OTHER), job(3, REQUEST)]);
    await notifier(tx).runOnce();
    expect(post).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(post.mock.calls[0]![1])).toContain(REQUEST);
    expect(JSON.stringify(post.mock.calls[1]![1])).toContain(OTHER);
    expect(db.claims).toBe(3);
    expect(db.rows.map((r) => r.state)).toEqual(['SENT', 'SENT', 'SENT']);
  });

  it('a notice that has used its three attempts is FAILED and is never posted', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { db, tx } = queueDb([job(1, REQUEST, { attempts: 3 })]);
    await notifier(tx).runOnce();
    expect(post).not.toHaveBeenCalled();
    expect(db.rows[0]!.state).toBe('FAILED');
  });

  it('repeated rate limits never exceed three POSTs in total, then the notice is FAILED', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: false, status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 1, permanent: false });
    const { db, tx } = queueDb([job(1)]);
    for (let run = 0; run < 6; run += 1) {
      await notifier(tx).runOnce();
      db.now += 5_000;
    }
    expect(post).toHaveBeenCalledTimes(3);
    expect(db.rows[0]!.state).toBe('FAILED');
    expect(db.rows[0]!.attempts).toBe(3);
  });

  it('a notice older than 15 minutes is closed as SKIPPED when the channel is on, and is not sent', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { db, tx } = queueDb([job(1, REQUEST, { created: 1_000_000_000_000 - 20 * MINUTE })]);
    await notifier(tx).runOnce();
    expect(post).not.toHaveBeenCalled();
    expect(db.rows[0]!.state).toBe('SKIPPED');
  });

  it('a notice inside 15 minutes is sent', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { db, tx } = queueDb([job(1, REQUEST, { created: 1_000_000_000_000 - 5 * MINUTE })]);
    await notifier(tx).runOnce();
    expect(post).toHaveBeenCalledTimes(1);
    expect(db.rows[0]!.state).toBe('SENT');
  });

  it('when the lease is no longer held before the POST, nothing is posted', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { tx } = queueDb([job(1)], { loseLease: true });
    await notifier(tx).runOnce();
    expect(post).not.toHaveBeenCalled();
  });

  it('a transient failure is retried after 60 seconds, and a permanent refusal is FAILED at once', async () => {
    const spy = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: false, status: 503, code: 'HTTP_503', permanent: false });
    const transient = queueDb([job(1, REQUEST, { attempts: 0 })]);
    await notifier(transient.tx).runOnce();
    expect(transient.db.rows[0]!.state).toBe('PENDING');
    expect(transient.db.rows[0]!.next - transient.db.now).toBe(60_000);

    spy.mockResolvedValue({ ok: false, status: 404, code: 'HTTP_404', permanent: true });
    const refused = queueDb([job(2)]);
    await notifier(refused.tx).runOnce();
    expect(refused.db.rows[0]!.state).toBe('FAILED');
  });

  it('a thrown client error never escapes runOnce', async () => {
    jest.spyOn(FetchDiscordClient.prototype, 'post').mockRejectedValue(new Error('socket hang up'));
    const { db, tx } = queueDb([job(1)]);
    await expect(notifier(tx).runOnce()).resolves.toBeUndefined();
    expect(db.rows[0]!.state).toBe('PENDING');
  });
});

describe('business chat link', () => {
  it('uses only the scheme and host of the configured base, dropping its path and query', () => {
    expect(businessChatLink('https://admin.example.test/some/path?x=1&y=2', REQUEST)).toBe(`https://admin.example.test/business/chat?request=${REQUEST}`);
    expect(businessChatLink('https://admin.example.test:8443/', REQUEST)).toBe(`https://admin.example.test:8443/business/chat?request=${REQUEST}`);
  });

  it('is undefined without a base or with an invalid one', () => {
    expect(businessChatLink(undefined, REQUEST)).toBeUndefined();
    expect(businessChatLink('not a url', REQUEST)).toBeUndefined();
  });

  it('the posted body carries the clean link, never the configured query', async () => {
    const post = jest.spyOn(FetchDiscordClient.prototype, 'post').mockResolvedValue({ ok: true, status: 204 } as DiscordResult);
    const { tx } = queueDb([job(1)]);
    await notifier(tx, config({ ops: { adminBaseUrl: 'https://admin.example.test/x?secret=1' } as never })).runOnce();
    const body = JSON.stringify(post.mock.calls[0]![1]);
    expect(body).toContain(`https://admin.example.test/business/chat?request=${REQUEST}`);
    expect(body).not.toContain('secret');
  });
});

describe('BusinessPushService tick with the Discord notice', () => {
  function pushService(discord: { runOnce: () => Promise<void> } | undefined) {
    const { db, tx } = queueDb([]);
    return { service: new BusinessPushService(tx, {} as never, {} as never, config({ businessPush: undefined }), discord as BusinessDiscordNotifier | undefined), db };
  }

  it('still completes when the Discord notice fails, and clears its guard for the next tick', async () => {
    const runOnce = jest.fn(async () => {
      throw new Error('discord down');
    });
    const { service } = pushService({ runOnce });
    await expect(service.tick()).resolves.toBeUndefined();
    await expect(service.tick()).resolves.toBeUndefined();
    expect(runOnce).toHaveBeenCalledTimes(2);
  });

  it('runs the Discord notice without VAPID configured (independent of Web Push)', async () => {
    const runOnce = jest.fn(async () => undefined);
    await pushService({ runOnce }).service.tick();
    expect(runOnce).toHaveBeenCalledTimes(1);
  });

  it('a Discord run still in progress does not block the next Web Push / OVERDUE tick', async () => {
    const { service, db } = pushService({ runOnce: () => new Promise<void>(() => undefined) });
    void service.tick();
    // Let the first tick finish its Web Push/OVERDUE part; its Discord part stays pending forever.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await service.tick();
    expect(db.reminders).toBe(2);
  });
});
