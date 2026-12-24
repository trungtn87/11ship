import { Inject, Injectable } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { EINVOICE_CLIENT, EinvoiceClient, FoundInvoice } from './einvoice-client';
import { EinvoiceConfig, readEinvoiceConfig } from './einvoice-config';
import { buildInvoiceRequest, einvoiceReference, vietnamDateTime } from './einvoice-payload';
import { EinvoiceQueue } from './einvoice-queue';
import { EinvoiceJob, EinvoiceJobUpdate, EinvoiceRepository } from './einvoice-repository';

const BATCH_SIZE = 20;
const POLL_SECONDS = 30;
const MAX_DELAY_SECONDS = 1800;
export const SEPAY_SETTLED_AFTER_MS = 2 * 60 * 60_000 + 15 * 60_000;
export const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

export type EinvoiceRunResult =
  | { readonly outcome: 'OFF' }
  | { readonly outcome: 'MISCONFIGURED'; readonly reason: string }
  | { readonly outcome: 'OK'; readonly needsAttention: readonly string[] };

@Injectable()
export class EinvoiceService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly jobs: EinvoiceRepository,
    private readonly queue: EinvoiceQueue,
    @Inject(EINVOICE_CLIENT) private readonly client: EinvoiceClient,
  ) {}

  async runOnce(env: NodeJS.ProcessEnv, now: () => number = Date.now): Promise<EinvoiceRunResult> {
    const settings = readEinvoiceConfig(env);
    if (settings.kind === 'MISCONFIGURED') {
      return { outcome: 'MISCONFIGURED', reason: settings.reason };
    }
    if (settings.kind === 'OFF' || now() < Date.parse(settings.config.enabledFromIso)) {
      return { outcome: 'OFF' };
    }
    const { config } = settings;
    const needsAttention: string[] = [];
    await this.transactions
      .withTransaction((context) => this.queue.enqueue(context, config))
      .catch((error: unknown) => needsAttention.push(`QUEUE_${safeErrorCode(error)}`));
    for (let handled = 0; handled < BATCH_SIZE; handled += 1) {
      const job = await this.transactions.withTransaction((context) => this.jobs.claimNext(context, config.environment));
      if (job === null) {
        break;
      }
      const update = await this.#advance(config, job, now);
      if (update === null) {
        continue;
      }
      await this.transactions.withTransaction((context) => this.jobs.finish(context, job, update));
      if (update.state === 'FAILED' || update.state === 'MANUAL') {
        needsAttention.push(update.error ?? update.state);
      }
    }
    return { outcome: 'OK', needsAttention };
  }

  async #advance(config: EinvoiceConfig, job: EinvoiceJob, now: () => number): Promise<EinvoiceJobUpdate | null> {
    if (job.providerAccountId !== config.providerAccountId) {
      return { state: 'MANUAL', error: 'PROVIDER_ACCOUNT_CHANGED' };
    }
    if (job.state === 'PENDING') {
      return this.#send(config, job, now);
    }
    try {
      return await this.#settle(config, job, now);
    } catch (error) {
      return this.#wait(job, now, safeErrorCode(error));
    }
  }

  async #send(config: EinvoiceConfig, job: EinvoiceJob, now: () => number): Promise<EinvoiceJobUpdate | null> {
    if (dayPassed(job, now)) {
      return { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' };
    }
    const refused = await this.client.authorize(config).catch((error: unknown) => safeErrorCode(error));
    if (refused !== null) {
      return { state: 'PENDING', error: refused, delaySeconds: backoff(job) };
    }
    if (dayPassed(job, now)) {
      return { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' };
    }
    if (!(await this.transactions.withTransaction((context) => this.jobs.markSending(context, job)))) {
      return null;
    }
    const created = await this.client.create(config, buildInvoiceRequest(config, job)).catch((error: unknown) => ({ kind: 'UNCERTAIN' as const, code: safeErrorCode(error) }));
    switch (created.kind) {
      case 'ACCEPTED':
        return { state: 'SUBMITTED', trackingCode: created.trackingCode, delaySeconds: POLL_SECONDS };
      case 'REFUSED':
        return { state: 'FAILED', error: created.code };
      case 'NOT_CREATED':
        return { state: 'PENDING', error: created.code, delaySeconds: backoff(job) };
      case 'UNCERTAIN':
        return { state: 'SENDING', error: created.code, delaySeconds: POLL_SECONDS };
    }
  }

  async #settle(config: EinvoiceConfig, job: EinvoiceJob, now: () => number): Promise<EinvoiceJobUpdate> {
    const status = job.trackingCode === null ? null : await this.client.checkCreation(config, job.trackingCode);
    if (status?.kind === 'PENDING') {
      return this.#wait(job, now);
    }
    if (status?.kind === 'SUCCESS' && status.invoice.status === 'issued') {
      return completed(job, status.invoice);
    }
    const found = await this.client.lookup(config, einvoiceReference(job.topupId));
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
    if (found.kind === 'NOT_FOUND' && status === null && now() - (job.sentAtMs ?? 0) >= SEPAY_SETTLED_AFTER_MS) {
      return dayPassed(job, now) ? { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' } : { state: 'PENDING', error: 'NOT_RECORDED' };
    }
    const unknown = [status, found].find((result) => result?.kind === 'UNKNOWN');
    return this.#wait(job, now, unknown?.kind === 'UNKNOWN' ? unknown.code : 'AWAITING_RESULT');
  }

  #wait(job: EinvoiceJob, now: () => number, error?: string): EinvoiceJobUpdate {
    if (now() - (job.sentAtMs ?? 0) >= GIVE_UP_AFTER_MS) {
      return { state: 'MANUAL', error: 'RESULT_UNCONFIRMED' };
    }
    return { state: job.state, delaySeconds: backoff(job), ...(error === undefined ? {} : { error }) };
  }
}

function dayPassed(job: EinvoiceJob, now: () => number): boolean {
  return vietnamDateTime(job.paidAtMs).slice(0, 10) !== vietnamDateTime(now()).slice(0, 10);
}

function backoff(job: EinvoiceJob): number {
  return Math.min(POLL_SECONDS * 2 ** Math.min(job.attempts - 1, 10), MAX_DELAY_SECONDS);
}

function completed(job: EinvoiceJob, invoice: FoundInvoice): EinvoiceJobUpdate {
  const number = invoice.invoiceNumber;
  if (invoice.referenceCode !== einvoiceReference(job.topupId) || invoice.totalVnd !== job.amountVnd || number === null || number === '0' || number.length > 32) {
    return { state: 'MANUAL', error: 'INVOICE_MISMATCH' };
  }
  return { state: 'ISSUED', invoiceNumber: number, pdfUrl: invoice.pdfUrl };
}
