import { Inject, Injectable, Optional } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { JsonLogger } from '../../platform/logging/json-logger';
import { APP_LOGGER } from '../../platform/logging/logging.module';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DISCORD_WEBHOOK_HOSTS, DiscordSeverity, NotificationKind } from './ops-constants';
import { OpsEngine } from './ops-engine';
import { OpsIncidentRepository, NotificationRow } from './ops-incident-repository';
import { OpsSettingsService, isValidDiscordWebhook } from './ops-settings-service';

export type DiscordResult =
  | { readonly ok: true; readonly status: number }
  | { readonly ok: false; readonly status: number | null; readonly code: string; readonly retryAfterSeconds?: number; readonly permanent: boolean };

export interface DiscordEmbed {
  readonly title: string;
  readonly description: string;
  readonly color: number;
  readonly fields: readonly { readonly name: string; readonly value: string; readonly inline: boolean }[];
  readonly timestamp: string;
  readonly footer: { readonly text: string };
}

export interface DiscordBody {
  readonly username: string;
  readonly allowed_mentions: { readonly parse: readonly string[] };
  readonly embeds: readonly DiscordEmbed[];
}

export interface CompactEmbed {
  readonly title: string;
  readonly description: string;
  readonly color: number;
  readonly footer: { readonly text: string };
}

export interface CompactBody {
  readonly username: string;
  readonly allowed_mentions: { readonly parse: readonly string[] };
  readonly embeds: readonly CompactEmbed[];
}

export interface DiscordClient {
  post(url: string, body: DiscordBody | CompactBody): Promise<DiscordResult>;
}

export const OPS_DISCORD_CLIENT = Symbol('OPS_DISCORD_CLIENT');

type Tone = 'SUCCESS' | DiscordSeverity;
const COLOR: Readonly<Record<Tone, number>> = { SUCCESS: 0x12b76a, CRITICAL: 0xd92d20, WARNING: 0xf79009, INFO: 0x3b82f6 };
const ICON: Readonly<Record<Tone, string>> = { SUCCESS: '✅', CRITICAL: '🚨', WARNING: '⚠️', INFO: 'ℹ️' };
const KIND_LABEL: Readonly<Record<NotificationKind, string>> = {
  OPEN: 'Sự cố mới',
  REMINDER: 'Nhắc: chưa nhận xử lý',
  ESCALATION: 'Nâng mức sự cố',
  RECOVERY: 'Đã phục hồi',
  SNOOZE_END: 'Hết thời gian tạm hoãn',
  TEST: 'Gửi thử',
  DEPLOY: 'Triển khai',
  MAINTENANCE: 'Bảo trì',
  BACKUP_OK: 'Sao lưu thành công',
  MENU_REVIEW: 'Món chờ duyệt',
  EINVOICE_ALERT: 'Hóa đơn điện tử cần xử lý',
};
const BACKUP_OK_TITLE: ReadonlyMap<string, string> = new Map([
  ['DAILY', 'Sao lưu hằng ngày thành công'],
  ['WEEKLY', 'Sao lưu hằng tuần thành công'],
  ['PRE_MIGRATION', 'Sao lưu trước migration thành công'],
  ['PRE_RESTORE', 'Sao lưu trước khôi phục thành công'],
  ['MANUAL', 'Sao lưu thủ công thành công'],
]);
export function backupOkTitle(kind: string | null | undefined): string {
  return (kind === null || kind === undefined ? undefined : BACKUP_OK_TITLE.get(kind)) ?? 'Sao lưu thành công';
}

const clip = (v: unknown, max: number): string => {
  const text = typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

export function vnTime(iso: unknown): string {
  const d = typeof iso === 'string' ? new Date(iso) : new Date(Number.NaN);
  if (Number.isNaN(d.getTime())) {
    return '-';
  }
  const parts = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric', hour12: false }).formatToParts(d);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('hour')}:${get('minute')} ${get('day')}/${get('month')}/${get('year')}`;
}

function backupFacts(c: Record<string, unknown>): { readonly kind: string | null; readonly size: string | null; readonly verified: boolean } {
  if ('backup_kind' in c) {
    return {
      kind: typeof c.backup_kind === 'string' ? c.backup_kind : null,
      size: typeof c.size_text === 'string' && c.size_text !== '' ? c.size_text : null,
      verified: c.verified === true,
    };
  }
  const title = typeof c.title === 'string' ? c.title : '';
  const detail = typeof c.detail === 'string' ? c.detail : '';
  const size = /Dung lượng: ([^.]+)\./.exec(detail)?.[1]?.trim() ?? null;
  return { kind: /^Sao lưu ([A-Z_]+) thành công$/.exec(title)?.[1] ?? null, size: size === null || size === 'không rõ' ? null : size, verified: detail.includes('đã kiểm tra') };
}

export function buildDiscordBody(n: Pick<NotificationRow, 'kind' | 'severity' | 'content'>, environment: string): CompactBody {
  const c = n.content;
  const tone: Tone = n.kind === 'RECOVERY' || n.kind === 'BACKUP_OK' || (n.kind === 'DEPLOY' && n.severity === 'INFO') ? 'SUCCESS' : n.severity;
  const code = typeof c.code === 'string' && c.code !== '' ? `[${clip(c.code, 32)}] ` : '';
  const lines: string[] = [];
  let heading: string;
  if (n.kind === 'BACKUP_OK') {
    const facts = backupFacts(c);
    heading = backupOkTitle(facts.kind);
    if (facts.size !== null) lines.push(`Dung lượng: **${clip(facts.size, 20)}**`);
    lines.push(facts.verified ? 'Đã lưu ngoài VPS và kiểm tra thành công.' : 'Đã lưu ngoài VPS.');
  } else {
    heading = typeof c.title === 'string' && c.title !== '' ? clip(c.title, 200) : KIND_LABEL[n.kind];
    const source = typeof c.source === 'string' && c.source !== '' && c.source !== KIND_LABEL[n.kind] ? ` · ${clip(c.source, 100)}` : '';
    lines.push(`${KIND_LABEL[n.kind]}${source}`);
    if (typeof c.impact === 'string' && c.impact !== '') lines.push(clip(c.impact, 300));
    if (typeof c.occurrences === 'number' && c.occurrences > 1) lines.push(`Số lần: ${c.occurrences}`);
    if (typeof c.detail === 'string' && c.detail !== '') lines.push(clip(c.detail, 300));
    if (typeof c.link === 'string' && c.link !== '') lines.push(`Admin (cần đăng nhập): ${clip(c.link, 300)}`);
  }
  const envLabel = clip(environment.charAt(0).toUpperCase() + environment.slice(1), 40);
  const at = typeof c.at === 'string' && !Number.isNaN(Date.parse(c.at)) ? vnTime(c.at) : null;
  return {
    username: '11Ship',
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: clip(`${ICON[tone]} ${code}${heading}`, 250),
        description: clip(lines.join('\n'), 1500),
        color: COLOR[tone],
        footer: { text: clip(at === null ? envLabel : `${envLabel} • ${at}`, 100) },
      },
    ],
  };
}

export interface FetchDiscordOptions {
  readonly allowLoopbackHttp?: boolean;
  readonly timeoutMs?: number;
}

export class FetchDiscordClient implements DiscordClient {
  readonly #loopback: boolean;
  readonly #timeoutMs: number;

  constructor(options: FetchDiscordOptions = {}) {
    this.#loopback = options.allowLoopbackHttp === true;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  async post(url: string, body: DiscordBody | CompactBody): Promise<DiscordResult> {
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return { ok: false, status: null, code: 'URL_INVALID', permanent: true };
    }
    const local = this.#loopback && (host === '127.0.0.1' || host === 'localhost') && url.startsWith('http://');
    if (!local && !(isValidDiscordWebhook(url) && DISCORD_WEBHOOK_HOSTS.includes(host))) {
      return { ok: false, status: null, code: 'URL_INVALID', permanent: true };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: controller.signal });
      await response.arrayBuffer().catch(() => undefined);
      if (response.status >= 200 && response.status < 300) {
        return { ok: true, status: response.status };
      }
      if (response.status === 429) {
        const header = Number(response.headers.get('retry-after'));
        return { ok: false, status: 429, code: 'RATE_LIMITED', retryAfterSeconds: Number.isFinite(header) && header > 0 ? Math.min(3600, Math.ceil(header)) : 30, permanent: false };
      }
      if (response.status >= 500) {
        return { ok: false, status: response.status, code: `HTTP_${response.status}`, permanent: false };
      }
      return { ok: false, status: response.status, code: `HTTP_${response.status}`, permanent: true };
    } catch {
      return { ok: false, status: null, code: controller.signal.aborted ? 'TIMEOUT' : 'NETWORK', permanent: false };
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface DispatchSummary {
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
  readonly rateLimited: boolean;
}

const LEASE_SECONDS = 90;
const STALE_AFTER_MS: Readonly<Partial<Record<NotificationKind, number>>> = { REMINDER: 2 * 3_600_000, SNOOZE_END: 6 * 3_600_000, MAINTENANCE: 6 * 3_600_000 };

@Injectable()
export class OpsDiscordDispatcher {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly incidents: OpsIncidentRepository,
    private readonly engine: OpsEngine,
    private readonly settings: OpsSettingsService,
    @Inject(OPS_DISCORD_CLIENT) private readonly client: DiscordClient,
    @Inject(APP_CONFIG) appConfig: AppConfig,
    @Optional() @Inject(APP_LOGGER) private readonly logger?: JsonLogger,
  ) {
    this.environment = appConfig.appEnv;
  }

  readonly environment: string;

  async runOnce(): Promise<DispatchSummary> {
    const claim = await this.transactions.withTransaction(async (context) => {
      const effective = await this.settings.load(context);
      const url = this.settings.webhookUrl(effective.row);
      if (!effective.discordEnabled || url === undefined) {
        const reason = url === undefined ? 'NOT_CONFIGURED' : 'DISABLED';
        const skipped = await this.incidents.skipAllPending(context, reason);
        return { skipped, rows: [] as NotificationRow[], url: undefined as string | undefined, effective };
      }
      const rows = await this.incidents.claimDue(context, effective.settings['alert.discord_max_per_run'] as number, LEASE_SECONDS);
      return { skipped: 0, rows, url, effective };
    });
    const summary = { claimed: claim.rows.length, sent: 0, retried: 0, failed: 0, skipped: claim.skipped, rateLimited: false };
    const max = claim.effective.settings['alert.discord_retry_max'] as number;
    const base = claim.effective.settings['alert.discord_retry_base_seconds'] as number;
    for (const row of claim.rows) {
      const url = claim.url as string;
      const staleMs = STALE_AFTER_MS[row.kind];
      if (staleMs !== undefined && Date.now() - row.createdAtMs > staleMs) {
        await this.transactions.withTransaction((context) => this.incidents.markSkipped(context, row.notificationId, 'STALE'));
        summary.skipped += 1;
        continue;
      }
      if (!(await this.transactions.withTransaction((context) => this.incidents.stillPending(context, row.notificationId)))) {
        continue;
      }
      let result: DiscordResult;
      try {
        result = await this.client.post(url, buildDiscordBody(row, this.environment));
      } catch (error) {
        result = { ok: false, status: null, code: 'CLIENT_ERROR', permanent: false };
        this.logger?.log('warn', 'ops_discord_client_failed', { code: safeErrorCode(error) });
      }
      if (result.ok) {
        const applied = await this.transactions.withTransaction(async (context) => {
          if (!(await this.incidents.markSent(context, row.notificationId, result.status))) {
            return false;
          }
          if (row.incidentId !== null) {
            await this.engine.logIncident(context, row.incidentId, 'INFO', 'DISCORD_SENT', `Đã gửi Discord: ${KIND_LABEL[row.kind]}`, { notification_id: row.notificationId, attempts: row.attempts + 1 });
          }
          return true;
        });
        if (applied) {
          summary.sent += 1;
        }
        continue;
      }
      if (result.code === 'RATE_LIMITED') {
        const recorded = await this.transactions.withTransaction((context) =>
          this.incidents.markAttemptFailed(context, row.notificationId, { errorCode: 'RATE_LIMITED', httpStatus: 429, giveUp: false, delaySeconds: (result.retryAfterSeconds ?? 30) + 1, countAttempt: false }),
        );
        summary.rateLimited = true;
        if (recorded) summary.retried += 1;
        break;
      }
      const attemptsAfter = row.attempts + 1;
      const giveUp = result.permanent || attemptsAfter >= max;
      const delay = Math.min(3600, base * 2 ** Math.min(row.attempts, 10));
      const recorded = await this.transactions.withTransaction(async (context) => {
        const applied = await this.incidents.markAttemptFailed(context, row.notificationId, { errorCode: result.code, httpStatus: result.status, giveUp, delaySeconds: giveUp ? 0 : delay, countAttempt: true });
        if (applied && row.incidentId !== null && (giveUp || row.attempts === 0)) {
          await this.engine.logIncident(context, row.incidentId, giveUp ? 'ERROR' : 'WARN', giveUp ? 'DISCORD_FAILED' : 'DISCORD_RETRY', giveUp ? `Gửi Discord thất bại (${result.code}), không gửi lại nữa` : `Gửi Discord lỗi (${result.code}), sẽ thử lại`, { notification_id: row.notificationId, attempts: attemptsAfter });
        }
        return applied;
      });
      if (!recorded) {
        continue;
      }
      if (giveUp) {
        summary.failed += 1;
      } else {
        summary.retried += 1;
      }
    }
    if (summary.failed > 0 || summary.sent > 0) {
      await this.transactions.withTransaction((context) =>
        this.engine.observe(context, {
          checkKey: 'discord_channel',
          source: 'OPS',
          state: summary.failed > 0 ? 'WARNING' : 'OK',
          value: { sent: summary.sent, failed: summary.failed },
          evidenceCode: summary.failed > 0 ? 'DISCORD_FAILED' : 'DISCORD_OK',
          staleAfterSeconds: 24 * 3600,
          title: 'Không gửi được cảnh báo qua Discord',
          impact: 'Cảnh báo chỉ hiển thị trong Admin Web cho đến khi kênh Discord hoạt động lại',
        }),
      );
    }
    return summary;
  }
}
