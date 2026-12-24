import { Inject, Injectable } from '@nestjs/common';
import { safeErrorCode } from '../../platform/common/safe-error';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { EINVOICE_CLIENT, EinvoiceClient, IssuedInvoice } from './einvoice-client';
import { EinvoiceConfig, readEinvoiceConfig } from './einvoice-config';
import { buildInvoiceRequest, einvoiceReference, vietnamDateTime } from './einvoice-payload';
import { EinvoiceQueue } from './einvoice-queue';
import { EinvoiceJob, EinvoiceJobUpdate, EinvoiceRepository } from './einvoice-repository';

const BATCH_SIZE = 20;
const POLL_SECONDS = 30;
const MAX_DELAY_SECONDS = 1800;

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

  async runOnce(env: NodeJS.ProcessEnv, nowMs: number = Date.now()): Promise<EinvoiceRunResult> {
    const settings = readEinvoiceConfig(env);
    if (settings.kind === 'OFF') {
      return { outcome: 'OFF' };
    }
    if (settings.kind === 'MISCONFIGURED') {
      return { outcome: 'MISCONFIGURED', reason: settings.reason };
    }
    const due = await this.transactions.withTransaction(async (context) => {
      await this.queue.enqueue(context, settings.config.enabledFromIso);
      return this.jobs.due(context, BATCH_SIZE);
    });
    const needsAttention: string[] = [];
    for (const job of due) {
      const update = await this.#advance(settings.config, job, nowMs).catch((error: unknown) => this.#retry(job, safeErrorCode(error)));
      await this.transactions.withTransaction((context) => this.jobs.update(context, job, update));
      if (update.state === 'FAILED' || update.state === 'MANUAL') {
        needsAttention.push(update.error ?? update.state);
      }
    }
    return { outcome: 'OK', needsAttention };
  }

  async #advance(config: EinvoiceConfig, job: EinvoiceJob, nowMs: number): Promise<EinvoiceJobUpdate> {
    if (job.state === 'SUBMITTED') {
      const status = await this.client.checkCreation(config, job.trackingCode ?? '');
      switch (status.kind) {
        case 'ISSUED':
          return this.#issued(status);
        case 'PENDING':
          return { state: 'SUBMITTED', delaySeconds: POLL_SECONDS };
        case 'REJECTED':
          return { state: 'FAILED', error: status.code };
        case 'RETRY':
          return this.#retry(job, status.code);
      }
    }
    const reference = einvoiceReference(job.topupId);
    const dayPassed = vietnamDateTime(job.paidAtMs).slice(0, 10) !== vietnamDateTime(nowMs).slice(0, 10);
    if (job.attempts > 0 || dayPassed) {
      const existing = await this.client.findByReference(config, reference);
      if (existing !== null) {
        return this.#issued(existing);
      }
    }
    if (dayPassed) {
      return { state: 'MANUAL', error: 'ISSUE_DATE_PASSED' };
    }
    const created = await this.client.create(config, buildInvoiceRequest(config, job));
    switch (created.kind) {
      case 'ACCEPTED':
        return { state: 'SUBMITTED', trackingCode: created.trackingCode, delaySeconds: POLL_SECONDS };
      case 'EXISTS': {
        const existing = await this.client.findByReference(config, reference);
        return existing === null ? this.#retry(job, 'REFERENCE_EXISTS') : this.#issued(existing);
      }
      case 'REJECTED':
        return { state: 'FAILED', error: created.code };
      case 'RETRY':
        return this.#retry(job, created.code);
    }
  }

  #issued(invoice: IssuedInvoice): EinvoiceJobUpdate {
    return { state: 'ISSUED', invoiceNumber: invoice.invoiceNumber, pdfUrl: invoice.pdfUrl };
  }

  #retry(job: EinvoiceJob, error: string): EinvoiceJobUpdate {
    return { state: job.state, error: error.slice(0, 64), delaySeconds: Math.min(60 * 2 ** Math.min(job.attempts, 10), MAX_DELAY_SECONDS) };
  }
}
