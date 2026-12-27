import { Inject, Injectable } from '@nestjs/common';
import { EINVOICE_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { safeErrorCode } from '../../platform/common/safe-error';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { EinvoiceAccountSource } from './einvoice-account';
import { EinvoiceBuyerSource } from './einvoice-buyer-source';
import { EINVOICE_CLIENT, EinvoiceClient, FoundInvoice } from './einvoice-client';
import { EinvoiceConfig, einvoiceEnvironmentOf, readEinvoiceConfig } from './einvoice-config';
import { buildInvoiceRequest, einvoiceReference, vietnamDateTime } from './einvoice-payload';
import { EinvoiceQueue } from './einvoice-queue';
import { chooseSeries } from './einvoice-series';
import { CLAIM_LEASE_SECONDS, EinvoiceJob, EinvoiceJobUpdate, EinvoiceRepository } from './einvoice-repository';

const BATCH_SIZE = 20;
const POLL_SECONDS = 30;
export const SEND_WINDOW_MS = (CLAIM_LEASE_SECONDS - 60) * 1000;
const MAX_DELAY_SECONDS = 1800;
export const SEPAY_SETTLED_AFTER_MS = 2 * 60 * 60_000 + 15 * 60_000;
export const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

export interface AttentionJob {
  readonly code: string;
  readonly topupId: string;
  readonly attempts: number;
}

export type EinvoiceRunResult =
  | { readonly outcome: 'OFF' }
  | { readonly outcome: 'MISCONFIGURED'; readonly reason: string }
  | { readonly outcome: 'OK'; readonly needsAttention: readonly string[]; readonly attention: readonly AttentionJob[]; readonly stuck: readonly string[]; readonly queueIssues: readonly string[]; readonly unresolved: readonly string[] };

@Injectable()
export class EinvoiceService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly jobs: EinvoiceRepository,
    private readonly queue: EinvoiceQueue,
    @Inject(EINVOICE_CLIENT) private readonly client: EinvoiceClient,
    private readonly settings: SystemSettingsReader,
    private readonly accounts: EinvoiceAccountSource,
    private readonly buyers: EinvoiceBuyerSource,
  ) {}

  async runOnce(env: NodeJS.ProcessEnv, now: () => number = Date.now): Promise<EinvoiceRunResult> {
    const settings = readEinvoiceConfig(env);
    const sinceOf = (state: { readonly value: boolean; readonly updatedAtMs: number | null }): number | null => (state.value ? state.updatedAtMs : null);
    if (settings.kind === 'MISCONFIGURED') {
      const state = await this.transactions.withTransaction((context) => this.settings.stateIn(context, EINVOICE_ENABLED));
      const environment = einvoiceEnvironmentOf(env);
      const watching = sinceOf(state) !== null || (environment !== null && (await this.transactions.withTransaction((context) => this.jobs.hasOpen(context, environment))));
      return watching ? { outcome: 'MISCONFIGURED', reason: settings.reason } : { outcome: 'OFF' };
    }
    const { config } = settings;
    const needsAttention: string[] = [];
    const attention: AttentionJob[] = [];
    const queueIssues: string[] = [];
    let sinceMs: number | null;
    try {
      sinceMs = await this.transactions.withTransaction(async (context) => {
        const since = sinceOf(await this.settings.sharedStateIn(context, EINVOICE_ENABLED));
        if (since !== null) {
          await this.queue.enqueue(context, config, new Date(since).toISOString());
        }
        return since;
      });
    } catch (error) {
      needsAttention.push(`QUEUE_${safeErrorCode(error)}`);
      queueIssues.push(`QUEUE_${safeErrorCode(error)}`);
      sinceMs = sinceOf(await this.transactions.withTransaction((context) => this.settings.stateIn(context, EINVOICE_ENABLED)));
    }
    try {
      for (let handled = 0; handled < BATCH_SIZE; handled += 1) {
        const sendBeforeMs = now() + SEND_WINDOW_MS;
        const job = await this.transactions.withTransaction((context) => this.jobs.claimNext(context, config.environment, sinceMs !== null));
        if (job === null) {
          break;
        }
        const update = await this.#advance(config, job, now, sendBeforeMs);
        if (update === null) {
          continue;
        }
        const written = await this.transactions.withTransaction((context) => this.jobs.finish(context, job, update));
        if (written && (update.state === 'FAILED' || update.state === 'MANUAL')) {
          needsAttention.push(update.error ?? update.state);
          attention.push({ code: update.error ?? update.state, topupId: job.topupId, attempts: job.attempts });
        }
      }
    } catch (error) {
      needsAttention.push(`RUN_${safeErrorCode(error)}`);
      queueIssues.push(`RUN_${safeErrorCode(error)}`);
    }
    const stuck = sinceMs === null ? [] : await this.#safely(queueIssues, 'STUCK', () => this.transactions.withTransaction((context) => this.jobs.stuckReasons(context, config.environment)));
    const unresolved = await this.#safely(queueIssues, 'UNRESOLVED', () => this.transactions.withTransaction((context) => this.jobs.unresolvedReasons(context, config.environment)));
    return { outcome: 'OK', needsAttention, attention, stuck, queueIssues, unresolved };
  }

  async #safely(issues: string[], tag: string, read: () => Promise<string[]>): Promise<string[]> {
    try {
      return await read();
    } catch (error) {
      issues.push(`${tag}_${safeErrorCode(error)}`);
      return [];
    }
  }

  async #advance(config: EinvoiceConfig, job: EinvoiceJob, now: () => number, sendBeforeMs: number): Promise<EinvoiceJobUpdate | null> {
    if (job.providerAccountId !== config.providerAccountId) {
      return { state: 'MANUAL', error: 'PROVIDER_ACCOUNT_CHANGED' };
    }
    return job.state === 'PENDING' ? this.#send(config, job, now, sendBeforeMs) : this.#settle(config, job, now);
  }

  async #send(config: EinvoiceConfig, job: EinvoiceJob, now: () => number, sendBeforeMs: number): Promise<EinvoiceJobUpdate | null> {
    if (dayPassed(job, now)) {
      return { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' };
    }
    const refused = await this.client.authorize(config).catch((error: unknown) => safeErrorCode(error));
    if (refused !== null) {
      return { state: 'PENDING', error: refused, delaySeconds: backoff(job) };
    }
    const account = await this.accounts.read(config, now()).catch((error: unknown) => ({ kind: 'UNKNOWN' as const, code: safeErrorCode(error) }));
    if (account.kind !== 'OK') {
      return { state: 'PENDING', error: `ACCOUNT_${account.code}`.slice(0, 64), delaySeconds: backoff(job) };
    }
    if (!account.account.active) {
      return { state: 'PENDING', error: 'ACCOUNT_INACTIVE', delaySeconds: backoff(job) };
    }
    const series = chooseSeries(account.account.templates, config.templateCode, now());
    if (series.kind !== 'OK') {
      return { state: 'PENDING', error: series.kind, delaySeconds: backoff(job) };
    }
    const marked = await this.transactions.withTransaction(async (context) => {
      if (!(await this.settings.sharedStateIn(context, EINVOICE_ENABLED)).value) {
        return 'SWITCH_OFF' as const;
      }
      if (!(await this.jobs.markSending(context, job))) {
        return 'TAKEN' as const;
      }
      return { buyer: job.asConsumer ? undefined : await this.buyers.buyerOf(context, job.sourceKind, job.topupId) };
    });
    if (marked === 'SWITCH_OFF') {
      return { state: 'PENDING', error: 'SWITCH_OFF', delaySeconds: POLL_SECONDS };
    }
    if (marked === 'TAKEN') {
      return null;
    }
    const maySend = (): boolean => now() < sendBeforeMs && !dayPassed(job, now);
    const created = await this.client.create(config, buildInvoiceRequest(config, { ...job, buyer: marked.buyer }, series.series), maySend).catch((error: unknown) => ({ kind: 'UNCERTAIN' as const, code: safeErrorCode(error) }));
    switch (created.kind) {
      case 'ACCEPTED':
        return { state: 'SUBMITTED', trackingCode: created.trackingCode, delaySeconds: POLL_SECONDS };
      case 'NOT_SENT':
        return dayPassed(job, now) ? { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' } : { state: 'PENDING', error: 'CLAIM_EXPIRED' };
      case 'REFUSED':
        return { state: 'FAILED', error: created.code };
      case 'NOT_CREATED':
        return { state: 'PENDING', error: created.code, delaySeconds: backoff(job) };
      case 'UNCERTAIN':
        return { state: 'SENDING', error: created.code, delaySeconds: POLL_SECONDS };
    }
  }

  async #settle(config: EinvoiceConfig, job: EinvoiceJob, now: () => number): Promise<EinvoiceJobUpdate> {
    const unreachable = (error: unknown) => ({ kind: 'UNKNOWN' as const, code: safeErrorCode(error) });
    const status = job.trackingCode === null ? null : await this.client.checkCreation(config, job.trackingCode).catch(unreachable);
    if (status?.kind === 'PENDING' && !expired(job, now)) {
      return this.#wait(job, now);
    }
    if (status?.kind === 'SUCCESS' && status.invoice.status === 'issued') {
      return completed(job, status.invoice);
    }
    const settledBySepay = now() - (job.sentAtMs ?? 0) >= SEPAY_SETTLED_AFTER_MS;
    const found = await this.client.lookup(config, einvoiceReference(job.topupId)).catch(unreachable);
    if (found.kind === 'FOUND' && found.invoice.status === 'issued') {
      return completed(job, found.invoice);
    }
    if (found.kind === 'FOUND' && found.invoice.status === 'cancelled') {
      return { state: 'MANUAL', error: 'INVOICE_CANCELLED' };
    }
    if (status?.kind === 'FAILED' && status.unconfirmed) {
      return { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' };
    }
    if (found.kind === 'NOT_FOUND' && status?.kind === 'FAILED') {
      return { state: 'FAILED', error: 'CREATION_FAILED' };
    }
    if (found.kind === 'NOT_FOUND' && status === null && settledBySepay) {
      return dayPassed(job, now) ? { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' } : { state: 'PENDING', error: 'NOT_RECORDED' };
    }
    const unknown = [status, found].find((result) => result?.kind === 'UNKNOWN');
    return this.#wait(job, now, unknown?.kind === 'UNKNOWN' ? unknown.code : 'AWAITING_RESULT');
  }

  #wait(job: EinvoiceJob, now: () => number, error?: string): EinvoiceJobUpdate {
    if (expired(job, now)) {
      return { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' };
    }
    return { state: job.state, delaySeconds: backoff(job), ...(error === undefined ? {} : { error }) };
  }
}

function expired(job: EinvoiceJob, now: () => number): boolean {
  return now() - (job.sentAtMs ?? 0) >= GIVE_UP_AFTER_MS;
}

function dayPassed(job: EinvoiceJob, now: () => number): boolean {
  return vietnamDateTime(job.paidAtMs).slice(0, 10) !== vietnamDateTime(now()).slice(0, 10);
}

function backoff(job: EinvoiceJob): number {
  return Math.min(POLL_SECONDS * 2 ** Math.min(job.attempts - 1, 10), MAX_DELAY_SECONDS);
}

export function completed(job: Pick<EinvoiceJob, 'topupId' | 'amountVnd'>, invoice: FoundInvoice): EinvoiceJobUpdate {
  const number = invoice.invoiceNumber;
  if (invoice.referenceCode !== einvoiceReference(job.topupId) || invoice.totalVnd !== job.amountVnd || number === null || number === '0' || number.length > 32) {
    return { state: 'MANUAL', error: 'INVOICE_MISMATCH' };
  }
  return { state: 'ISSUED', invoiceNumber: number, pdfUrl: invoice.pdfUrl };
}
