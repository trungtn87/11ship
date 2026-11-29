import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DiscordBody, DiscordClient, DiscordResult, FetchDiscordClient } from '../ops/ops-discord';
import { DriverRepository } from '../driver/driver-repository';
import { TransactionManager } from '../transaction/transaction-manager';

// One-way Discord notice for the business finance chat. The body carries ONLY: a fixed title, the kind, the displayed request code, the requested
// amount and a link to the chat. Never chat text, balances, names or other personal data. Called from BusinessPushService.tick(); it owns no timer.

export type BusinessNoticeKind = 'TOPUP' | 'SHOP_PAYMENT';

export interface BusinessNoticeInput {
  readonly kind: BusinessNoticeKind;
  /** Displayed code: the shipper code (SH000002) for a top-up, the first 8 characters of the request id for a shop payment. */
  readonly code: string;
  readonly amountVnd: string;
  /** Absolute chat link, or undefined when no Web Admin origin is configured (then the path is named instead). */
  readonly link: string | undefined;
  readonly environment: string;
  readonly now: Date;
}

const KIND_LABEL: Readonly<Record<BusinessNoticeKind, string>> = { TOPUP: 'Nạp ví', SHOP_PAYMENT: 'Thanh toán quán' };
const TITLE = 'Có cập nhật mới ở Trao đổi tài chính';
const LOCATION = 'Web Admin → Business → Trao đổi tài chính';

/** Pure: the same input always gives the same body; the only variable parts are the four fields above and the time. */
export function buildBusinessNotice(input: BusinessNoticeInput): DiscordBody {
  const amount = `${new Intl.NumberFormat('vi-VN').format(Number(input.amountVnd))} đ`;
  return {
    username: '11Ship',
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: TITLE,
        description: `${KIND_LABEL[input.kind]} ${input.code}`,
        color: 0x3b82f6,
        fields: [
          { name: 'Số tiền yêu cầu', value: amount, inline: true },
          { name: 'Mở trao đổi', value: input.link ?? LOCATION, inline: false },
        ],
        timestamp: input.now.toISOString(),
        footer: { text: `11Ship • ${input.environment}`.slice(0, 100) },
      },
    ],
  };
}

const LEASE_SECONDS = 90;
const BATCH = 20;
const MAX_ATTEMPTS = 3;

interface ClaimedJob {
  readonly sequence_no: string;
  readonly request_id: string;
  readonly attempts: number;
}

interface RequestRow {
  readonly request_id: string;
  readonly kind: string;
  readonly amount_requested_vnd: string;
  readonly owner_user_id: string;
  readonly shipper_code?: string | null;
}

@Injectable()
export class BusinessDiscordNotifier {
  private readonly log = new Logger(BusinessDiscordNotifier.name);
  // Not injected: the real client is the M13 one (HTTPS only to Discord, no redirect, timeout). Tests replace it through its prototype.
  private readonly client: DiscordClient = new FetchDiscordClient();

  constructor(
    private readonly tx: TransactionManager,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly drivers: DriverRepository,
  ) {}

  /** Sends at most one message per request per run. Never throws: every failure is recorded on the job and logged by code only. */
  async runOnce(): Promise<void> {
    const url = this.config.businessDiscord?.webhookUrl;
    const lease = randomUUID();
    const claimed = await this.tx.withTransaction(async (c) => {
      if (url === undefined) {
        // Off: pending notices are closed as SKIPPED, so turning the channel on later never announces an old backlog.
        await c.query(`UPDATE app.business_discord_jobs SET state='SKIPPED' WHERE state='PENDING'`);
        return { jobs: [] as ClaimedJob[], requests: [] as RequestRow[] };
      }
      const jobs = (
        await c.query<ClaimedJob>(
          `WITH due AS (SELECT sequence_no FROM app.business_discord_jobs WHERE state='PENDING' AND next_at<=clock_timestamp() ORDER BY sequence_no LIMIT $2 FOR UPDATE SKIP LOCKED)
           UPDATE app.business_discord_jobs j SET attempts=j.attempts+1, next_at=clock_timestamp()+make_interval(secs => $3::double precision), lease_token=$1::uuid
           FROM due WHERE j.sequence_no=due.sequence_no
           RETURNING j.sequence_no::text AS sequence_no, j.request_id::text AS request_id, j.attempts`,
          [lease, BATCH, LEASE_SECONDS],
        )
      ).rows.sort((a, b) => Number(a.sequence_no) - Number(b.sequence_no));
      if (jobs.length === 0) {
        return { jobs, requests: [] as RequestRow[] };
      }
      const ids = [...new Set(jobs.map((j) => j.request_id))];
      const rows = (
        await c.query<RequestRow>(
          `SELECT r.request_id::text AS request_id, r.kind, r.amount_requested_vnd::text AS amount_requested_vnd, r.owner_user_id::text AS owner_user_id
           FROM app.business_finance_requests r WHERE r.request_id=ANY($1::uuid[])`,
          [ids],
        )
      ).rows;
      // The shipper code comes through the Driver module's repository (the only code allowed to read the drivers table).
      const codes = await this.drivers.codesForUsers(
        c,
        rows.filter((r) => r.kind === 'TOPUP').map((r) => r.owner_user_id),
      );
      const requests = rows.map((r) => ({ ...r, shipper_code: codes.get(r.owner_user_id) ?? null }));
      return { jobs, requests };
    });
    if (url === undefined || claimed.jobs.length === 0) {
      return;
    }
    const requests = new Map(claimed.requests.map((r) => [r.request_id, r]));
    const groups = new Map<string, ClaimedJob[]>();
    for (const job of claimed.jobs) {
      groups.set(job.request_id, [...(groups.get(job.request_id) ?? []), job]);
    }
    const adminOrigin = this.config.ops?.adminBaseUrl ?? this.config.adminAuth?.allowedOrigins[0];
    const entries = [...groups.entries()];
    for (let index = 0; index < entries.length; index += 1) {
      const [requestId, jobs] = entries[index]!;
      const row = requests.get(requestId);
      let result: DiscordResult;
      if (row === undefined || (row.kind !== 'TOPUP' && row.kind !== 'SHOP_PAYMENT')) {
        result = { ok: false, status: null, code: 'REQUEST_MISSING', permanent: true };
      } else {
        const kind: BusinessNoticeKind = row.kind;
        const body = buildBusinessNotice({
          kind,
          code: kind === 'TOPUP' ? (row.shipper_code ?? 'Shipper') : requestId.slice(0, 8).toUpperCase(),
          amountVnd: row.amount_requested_vnd,
          link: adminOrigin === undefined ? undefined : `${adminOrigin.replace(/\/+$/, '')}/business/chat?request=${requestId}`,
          environment: this.config.appEnv,
          now: new Date(),
        });
        try {
          result = await this.client.post(url, body);
        } catch {
          result = { ok: false, status: null, code: 'CLIENT_ERROR', permanent: false };
        }
      }
      if (result.ok) {
        for (const job of jobs) await this.settle(job, lease, 'SENT', 0, true);
        continue;
      }
      if (result.code === 'RATE_LIMITED') {
        // Discord asked to wait: this group and the rest of the run go back to the queue without using an attempt.
        const delay = result.retryAfterSeconds ?? 30;
        for (const [, rest] of entries.slice(index)) for (const job of rest) await this.settle(job, lease, 'PENDING', delay, false);
        return;
      }
      this.log.warn(`business_discord_notice_failed code=${result.code}`);
      for (const job of jobs) {
        if (result.permanent || job.attempts >= MAX_ATTEMPTS) {
          await this.settle(job, lease, 'FAILED', 0, true);
        } else {
          await this.settle(job, lease, 'PENDING', job.attempts === 1 ? 60 : 300, true);
        }
      }
    }
  }

  private async settle(job: ClaimedJob, lease: string, state: 'SENT' | 'FAILED' | 'PENDING', delaySeconds: number, countAttempt: boolean): Promise<void> {
    await this.tx.withTransaction((c) =>
      c.query(
        `UPDATE app.business_discord_jobs SET state=$3, lease_token=NULL, next_at=clock_timestamp()+make_interval(secs => $4::double precision),
           attempts=CASE WHEN $5::boolean THEN attempts ELSE GREATEST(attempts-1,0) END
         WHERE sequence_no=$1::bigint AND lease_token=$2::uuid`,
        [job.sequence_no, lease, state, delaySeconds, countAttempt],
      ),
    );
  }
}
