import { Inject, Injectable } from '@nestjs/common';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor, LockedActor } from '../admin-provisioning/admin-system-actor';
import { EINVOICE_ENABLED } from '../system-settings/system-settings-constants';
import { SystemSettingsReader } from '../system-settings/system-settings-reader';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { AdminJob, EinvoiceAdminWriter } from '../../integrations/einvoice/einvoice-admin-writer';
import { EinvoiceAdminReader } from '../../integrations/einvoice/einvoice-admin-reader';
import { einvoiceDetailView } from '../../integrations/einvoice/einvoice-admin-view';
import { EINVOICE_CLIENT, EinvoiceClient } from '../../integrations/einvoice/einvoice-client';
import { EinvoiceConfig, einvoiceEnvironmentOf, readEinvoiceConfig } from '../../integrations/einvoice/einvoice-config';
import { einvoiceReference, vietnamDateTime } from '../../integrations/einvoice/einvoice-payload';
import { askProvider, RecheckOutcome } from '../../integrations/einvoice/einvoice-review';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError, EinvoiceNotReadyError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { RecheckBody, RecordBody, ResendBody } from './admin-einvoice-action-validation';

const OPERATION = { recheck: 'admin.einvoice.recheck.v1', resend: 'admin.einvoice.resend.v1', record: 'admin.einvoice.record.v1' } as const;
const RESOURCE = 'einvoice_job';
const RECHECKABLE: readonly string[] = ['SENDING', 'SUBMITTED', 'FAILED', 'MANUAL'];
const RESENDABLE: readonly string[] = ['FAILED', 'MANUAL'];
const NO_RESEND: readonly string[] = ['RESULT_UNCONFIRMED', 'INVOICE_MISMATCH', 'INVOICE_CANCELLED', 'PROVIDER_ACCOUNT_CHANGED'];
const NUMBER_INDEX = 'einvoice_jobs_recorded_number_uq';

const sameDay = (a: number, b: number): boolean => vietnamDateTime(a).slice(0, 10) === vietnamDateTime(b).slice(0, 10);
const conflict = (): never => {
  throw new AppError('EINVOICE_JOB_STATE_CONFLICT');
};

@Injectable()
export class AdminEinvoiceActions {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actor: AdminSystemActor,
    private readonly audit: AuditWriter,
    private readonly writer: EinvoiceAdminWriter,
    private readonly reader: EinvoiceAdminReader,
    private readonly settings: SystemSettingsReader,
    private readonly shipperTopups: WalletInvoiceSourceReader,
    private readonly shopTopups: ShopWalletInvoiceSourceReader,
    @Inject(EINVOICE_CLIENT) private readonly client: EinvoiceClient,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async recheck(sessionToken: string | undefined, csrf: unknown, topupId: string, body: RecheckBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrf });
    const config = this.#config();
    const seen = await this.#peek(known, config, topupId);
    const answer = this.#recheckable(seen, config) ? await askProvider(this.client, config, seen) : undefined;
    return this.#run(known, OPERATION.recheck, { topup_id: topupId, reason: body.reason }, key, async (context, locked) => {
      const job = await this.#lockedJob(context, config, topupId);
      if (answer === undefined || !this.#recheckable(job, config) || job.state !== seen.state || job.attempts !== seen.attempts) {
        return conflict();
      }
      const result = await this.#applyRecheck(context, config, job, answer);
      await this.#record(context, locked, meta.requestId, OPERATION.recheck, topupId, { reason: body.reason, state_before: job.state, result });
      return this.#payload(context, config, topupId, { result });
    });
  }

  async resend(sessionToken: string | undefined, csrf: unknown, topupId: string, body: ResendBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrf });
    const config = this.#config();
    const seen = await this.#peek(known, config, topupId);
    const open = this.#resendable(seen, config, Date.now());
    const asked = open ? await this.client.lookup(config, einvoiceReference(topupId)).catch(() => ({ kind: 'UNKNOWN' as const, code: 'ERROR' })) : undefined;
    return this.#run(known, OPERATION.resend, { topup_id: topupId, reason: body.reason, as_consumer: body.asConsumer }, key, async (context, locked) => {
      const job = await this.#lockedJob(context, config, topupId);
      this.#assertResendable(job, config, await freshClockMs(context));
      if (asked === undefined || job.state !== seen.state || job.attempts !== seen.attempts || job.lastError !== seen.lastError) {
        return conflict();
      }
      if (asked.kind === 'FOUND') {
        throw new AppError('EINVOICE_ALREADY_AT_PROVIDER');
      }
      if (asked.kind !== 'NOT_FOUND') {
        throw new AppError('EINVOICE_PROVIDER_UNREACHABLE');
      }
      if (!(await this.settings.stateIn(context, EINVOICE_ENABLED)).value) {
        throw new AppError('EINVOICE_SWITCH_OFF');
      }
      if (!(await this.writer.requeue(context, config.environment, topupId, body.asConsumer))) {
        conflict();
      }
      await this.#record(context, locked, meta.requestId, OPERATION.resend, topupId, { reason: body.reason, state_before: job.state, state: 'PENDING', as_consumer: body.asConsumer });
      return this.#payload(context, config, topupId, {});
    });
  }

  async record(sessionToken: string | undefined, csrf: unknown, topupId: string, body: RecordBody, key: string | readonly string[] | undefined, meta: { requestId: string }): Promise<IdempotentOutcome> {
    const known = await this.actor.precheck(sessionToken, { required: true, header: csrf });
    const environment = einvoiceEnvironmentOf(process.env);
    if (environment === null) {
      throw new EinvoiceNotReadyError('EINVOICE_BASE_URL');
    }
    const config = { environment };
    const logical = { topup_id: topupId, reason: body.reason, kind: body.sourceKind, invoice_series: body.invoiceSeries, invoice_number: body.invoiceNumber, invoice_date: body.invoiceDate, note: body.note };
    return this.#run(known, OPERATION.record, logical, key, async (context, locked) => {
      const nowMs = await freshClockMs(context);
      const today = vietnamDateTime(nowMs).slice(0, 10);
      if (body.invoiceDate > today) {
        throw new AppError('ADMIN_INPUT_INVALID');
      }
      const invoice = { invoiceSeries: body.invoiceSeries, invoiceNumber: body.invoiceNumber, invoiceDate: body.invoiceDate, note: body.note, userId: known.userId };
      const job = await this.writer.lock(context, config.environment, topupId);
      let before = 'NONE';
      try {
        if (job !== undefined) {
          if (job.sourceKind !== body.sourceKind || !(RESENDABLE.includes(job.state) || (job.state === 'PENDING' && !sameDay(job.paidAtMs, nowMs)))) {
            conflict();
          }
          before = job.state;
          if (!(await this.writer.record(context, config.environment, topupId, invoice))) {
            conflict();
          }
        } else {
          const topups = body.sourceKind === 'SHIPPER_TOPUP' ? this.shipperTopups : this.shopTopups;
          const topup = await topups.amountOf(context, topupId);
          if (topup === undefined) {
            throw new AppError('TOPUP_REQUEST_NOT_FOUND');
          }
          if (!(await this.writer.insertRecorded(context, config.environment, { ...invoice, topupId, sourceKind: body.sourceKind, amountVnd: topup.amountVnd, paidAtIso: topup.paidAtIso }))) {
            conflict();
          }
        }
      } catch (error) {
        if ((error as { constraint?: string }).constraint === NUMBER_INDEX) {
          throw new AppError('EINVOICE_NUMBER_DUPLICATE');
        }
        throw error;
      }
      await this.#record(context, locked, meta.requestId, OPERATION.record, topupId, { reason: body.reason, state_before: before, state: 'RECORDED', invoice_series: body.invoiceSeries, invoice_number: body.invoiceNumber });
      return this.#payload(context, config, topupId, {});
    });
  }

  #recheckable(job: AdminJob, config: EinvoiceConfig): boolean {
    return RECHECKABLE.includes(job.state) && job.providerAccountId === config.providerAccountId;
  }

  #mayResend(job: AdminJob, config: EinvoiceConfig): boolean {
    return (
      RESENDABLE.includes(job.state) &&
      job.providerAccountId === config.providerAccountId &&
      !NO_RESEND.includes(job.lastError ?? '') &&
      (job.trackingCode === null || job.lastError === 'CREATION_FAILED')
    );
  }

  #resendable(job: AdminJob, config: EinvoiceConfig, nowMs: number): boolean {
    return this.#mayResend(job, config) && sameDay(job.paidAtMs, nowMs);
  }

  #assertResendable(job: AdminJob, config: EinvoiceConfig, nowMs: number): void {
    if (!this.#mayResend(job, config)) {
      conflict();
    }
    if (!sameDay(job.paidAtMs, nowMs)) {
      throw new AppError('EINVOICE_DAY_PASSED');
    }
  }

  async #applyRecheck(context: TransactionContext, config: EinvoiceConfig, job: AdminJob, answer: RecheckOutcome): Promise<string> {
    if (answer.kind === 'NOT_FOUND') {
      return 'NOT_FOUND';
    }
    if (answer.kind === 'UNREACHABLE') {
      return 'UNREACHABLE';
    }
    if (!(await this.writer.settle(context, config.environment, job, answer.update))) {
      conflict();
    }
    return answer.update.state === 'ISSUED' ? 'ISSUED' : (answer.update.error ?? 'MANUAL');
  }

  #config(): EinvoiceConfig {
    const read = readEinvoiceConfig(process.env);
    if (read.kind === 'MISCONFIGURED') {
      throw new EinvoiceNotReadyError(read.reason);
    }
    return read.config;
  }

  async #peek(known: SessionLookup, config: Pick<EinvoiceConfig, 'environment'>, topupId: string): Promise<AdminJob> {
    const job = await this.transactions.withTransaction(async (context) => {
      await this.#lockSystem(context, known);
      return this.writer.peek(context, config.environment, topupId);
    });
    if (job === undefined) {
      throw new AppError('EINVOICE_JOB_NOT_FOUND');
    }
    return job;
  }

  async #lockedJob(context: TransactionContext, config: Pick<EinvoiceConfig, 'environment'>, topupId: string): Promise<AdminJob> {
    const job = await this.writer.lock(context, config.environment, topupId);
    if (job === undefined) {
      throw new AppError('EINVOICE_JOB_NOT_FOUND');
    }
    return job;
  }

  async #payload(context: TransactionContext, config: Pick<EinvoiceConfig, 'environment'>, topupId: string, extra: JsonObject): Promise<{ status: number; replayGuard: JsonObject; payload: JsonObject }> {
    const row = await this.reader.find(context, config.environment, topupId);
    if (row === undefined) {
      throw new AppError('EINVOICE_JOB_NOT_FOUND');
    }
    return { status: 200, replayGuard: {}, payload: { ...einvoiceDetailView(row), ...extra } };
  }

  #run(
    known: SessionLookup,
    operationId: string,
    logicalRequest: JsonObject,
    key: string | readonly string[] | undefined,
    work: (context: TransactionContext, locked: LockedActor) => Promise<{ status: number; replayGuard: JsonObject; payload: JsonObject }>,
  ): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: PROVISIONING_SCOPE_TYPE,
        scopeId: known.userId,
        operationId,
        idempotencyKey: key,
        logicalRequest,
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            if (guard.actor_user_id !== known.userId) {
              throw new AppError('ADMIN_SESSION_INVALID');
            }
            await this.#lockSystem(context, known);
            return true;
          },
        },
      },
      async (context) => {
        const locked = await this.#lockSystem(context, known);
        const done = await work(context, locked);
        return { ...done, replayGuard: { actor_user_id: known.userId } };
      },
    );
  }

  async #lockSystem(context: TransactionContext, known: SessionLookup): Promise<LockedActor> {
    await setBusinessLockTimeout(context, this.#lockTimeoutMs);
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    this.actor.assertLive(locked, await freshClockMs(context));
    return locked;
  }

  async #record(context: TransactionContext, locked: LockedActor, requestId: string, action: string, topupId: string, metadata: Readonly<Record<string, string | number | boolean>>): Promise<void> {
    await this.audit.append(context, {
      requestId,
      actorType: locked.checked.membership.adminRole,
      actorId: locked.known.userId,
      action,
      resourceType: RESOURCE,
      resourceId: topupId,
      resourceVersion: null,
      outcome: 'SUCCESS',
      metadata,
    });
  }
}
