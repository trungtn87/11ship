import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { DiscordBody, DiscordClient, DiscordResult, FetchDiscordClient } from '../ops/ops-discord';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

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

/**
 * The chat link for a request: only the scheme and host of the configured Web Admin base (its path and query are dropped), then /business/chat
 * with the request id as the one query parameter, built with URL and searchParams. Undefined when the base is missing or not a valid URL.
 */
export function businessChatLink(base: string | undefined, requestId: string): string | undefined {
  if (base === undefined) return undefined;
  try {
    const url = new URL('/business/chat', new URL(base).origin);
    url.searchParams.set('request', requestId);
    return url.toString();
  } catch {
    return undefined;
  }
}

// Lease longer than one POST (10 s timeout) plus margin, for ONE request's jobs. Every POST attempt uses one of MAX_ATTEMPTS, rate-limited ones included.
export const LEASE_SECONDS = 90;
export const MAX_ATTEMPTS = 3;
// A notice older than this when the channel is (or comes back) on is closed as SKIPPED, never sent: no announcement of an old backlog.
export const STALE_MINUTES = 15;
// Upper bound of POSTs in one run, so a backlog cannot keep the run going for minutes.
export const MAX_POSTS_PER_RUN = 10;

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
}

interface Batch {
  readonly jobs: readonly ClaimedJob[];
  readonly request: RequestRow | undefined;
  readonly shipperCode: string | undefined;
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

  /**
   * Sends at most one message per request, one request at a time: each request is claimed right before its POST, under its own lease.
   * Never throws to the caller; every outcome is recorded on the jobs and logged by code only.
   * Limit of the design: if Discord accepts a message and the SENT write then fails, the lease expires and the same notice may be sent once more.
   */
  async runOnce(): Promise<void> {
    const url = this.config.businessDiscord?.webhookUrl;
    if (url === undefined) {
      // Off: pending notices are closed as SKIPPED, so turning the channel on later never announces an old backlog.
      await this.tx.withTransaction((c) => c.query(`UPDATE app.business_discord_jobs SET state='SKIPPED' WHERE state='PENDING'`));
      return;
    }
    for (let posts = 0; posts < MAX_POSTS_PER_RUN; posts += 1) {
      const lease = randomUUID();
      const batch = await this.claimOneRequest(lease);
      if (batch === undefined) return;
      if (!(await this.stillOwned(lease, batch.jobs.length))) {
        this.log.warn('business_discord_lease_lost');
        return;
      }
      const result = await this.post(url, batch);
      for (const job of batch.jobs) await this.finish(job, lease, result);
      if (!result.ok) this.log.warn(`business_discord_notice_failed code=${result.code}`);
      // Discord asked to wait: the run ends here; the jobs already carry their retry time.
      if (!result.ok && result.code === 'RATE_LIMITED') return;
    }
  }

  /** Closes stale and exhausted jobs, then claims the oldest due request with all its due jobs, in one transaction. */
  private async claimOneRequest(lease: string): Promise<Batch | undefined> {
    return this.tx.withTransaction(async (c) => {
      await c.query(
        `UPDATE app.business_discord_jobs SET state='SKIPPED', lease_token=NULL WHERE state='PENDING' AND created_at<clock_timestamp()-make_interval(mins => $1::int)`,
        [STALE_MINUTES],
      );
      await c.query(`UPDATE app.business_discord_jobs SET state='FAILED', lease_token=NULL WHERE state='PENDING' AND attempts>=$1`, [MAX_ATTEMPTS]);
      const jobs = (
        await c.query<ClaimedJob>(
          `WITH first AS (SELECT request_id FROM app.business_discord_jobs WHERE state='PENDING' AND next_at<=clock_timestamp() ORDER BY sequence_no LIMIT 1),
           due AS (SELECT j.sequence_no FROM app.business_discord_jobs j JOIN first f ON f.request_id=j.request_id
             WHERE j.state='PENDING' AND j.next_at<=clock_timestamp() AND j.attempts<$2 ORDER BY j.sequence_no FOR UPDATE OF j SKIP LOCKED)
           UPDATE app.business_discord_jobs j SET attempts=j.attempts+1, next_at=clock_timestamp()+make_interval(secs => $3::double precision), lease_token=$1::uuid
           FROM due WHERE j.sequence_no=due.sequence_no
           RETURNING j.sequence_no::text AS sequence_no, j.request_id::text AS request_id, j.attempts`,
          [lease, MAX_ATTEMPTS, LEASE_SECONDS],
        )
      ).rows.sort((a, b) => Number(a.sequence_no) - Number(b.sequence_no));
      if (jobs.length === 0) return undefined;
      const requestId = jobs[0]!.request_id;
      const request = (
        await c.query<RequestRow>(
          `SELECT r.request_id::text AS request_id, r.kind, r.amount_requested_vnd::text AS amount_requested_vnd, r.owner_user_id::text AS owner_user_id
           FROM app.business_finance_requests r WHERE r.request_id=$1::uuid`,
          [requestId],
        )
      ).rows[0];
      // The shipper code comes through the Driver module's repository (the only code allowed to read the drivers table).
      const codes = request?.kind === 'TOPUP' ? await this.drivers.codesForUsers(c, [request.owner_user_id]) : new Map<string, string>();
      return { jobs, request, shipperCode: request === undefined ? undefined : codes.get(request.owner_user_id) };
    });
  }

  /** The lease written by the claim is still held by exactly these jobs, right before the POST. */
  private async stillOwned(lease: string, expected: number): Promise<boolean> {
    const rows = (
      await this.tx.withTransaction((c) =>
        c.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.business_discord_jobs WHERE lease_token=$1::uuid AND state='PENDING'`, [lease]),
      )
    ).rows;
    return rows[0]?.n === expected;
  }

  private async post(url: string, batch: Batch): Promise<DiscordResult> {
    const row = batch.request;
    if (row === undefined || (row.kind !== 'TOPUP' && row.kind !== 'SHOP_PAYMENT')) {
      return { ok: false, status: null, code: 'REQUEST_MISSING', permanent: true };
    }
    const kind: BusinessNoticeKind = row.kind;
    const body = buildBusinessNotice({
      kind,
      code: kind === 'TOPUP' ? (batch.shipperCode ?? 'Shipper') : row.request_id.slice(0, 8).toUpperCase(),
      amountVnd: row.amount_requested_vnd,
      link: businessChatLink(this.config.ops?.adminBaseUrl ?? this.config.adminAuth?.allowedOrigins[0], row.request_id),
      environment: this.config.appEnv,
      now: new Date(),
    });
    try {
      return await this.client.post(url, body);
    } catch {
      return { ok: false, status: null, code: 'CLIENT_ERROR', permanent: false };
    }
  }

  /** Writes the outcome of one POST attempt on one job. The attempt was already counted at claim time. */
  private async finish(job: ClaimedJob, lease: string, result: DiscordResult): Promise<void> {
    if (result.ok) {
      await this.settle(job, lease, 'SENT', 0);
    } else if (result.permanent || job.attempts >= MAX_ATTEMPTS) {
      await this.settle(job, lease, 'FAILED', 0);
    } else if (result.code === 'RATE_LIMITED') {
      await this.settle(job, lease, 'PENDING', result.retryAfterSeconds ?? 30);
    } else {
      await this.settle(job, lease, 'PENDING', job.attempts === 1 ? 60 : 300);
    }
  }

  private async settle(job: ClaimedJob, lease: string, state: 'SENT' | 'FAILED' | 'PENDING', delaySeconds: number): Promise<void> {
    await this.tx.withTransaction((c) =>
      c.query(
        `UPDATE app.business_discord_jobs SET state=$3, lease_token=NULL, next_at=clock_timestamp()+make_interval(secs => $4::double precision)
         WHERE sequence_no=$1::bigint AND lease_token=$2::uuid`,
        [job.sequence_no, lease, state, delaySeconds],
      ),
    );
  }
}
