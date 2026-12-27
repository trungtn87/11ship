import { Inject, Injectable } from '@nestjs/common';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { setBusinessLockTimeout } from '../admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { FinanceAccessParticipant } from '../../finance/finance-access/finance-access-participant';
import { FINANCE_PERMISSION_READ } from '../../finance/finance-access/finance-access-constants';
import { encodeCursor } from '../../finance/wallet-topup/topup-request-validation';
import { EinvoiceAdminFilter, EinvoiceAdminReader } from '../../integrations/einvoice/einvoice-admin-reader';
import { einvoiceDetailView, einvoiceRowView } from '../../integrations/einvoice/einvoice-admin-view';
import { einvoiceEnvironmentOf } from '../../integrations/einvoice/einvoice-config';
import { AppError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

@Injectable()
export class AdminEinvoiceService {
  readonly #lockTimeoutMs: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly actor: AdminSystemActor,
    private readonly access: FinanceAccessParticipant,
    private readonly reader: EinvoiceAdminReader,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#lockTimeoutMs = appConfig.idempotency.businessLockTimeoutMs;
  }

  async list(sessionToken: string | undefined, filter: EinvoiceAdminFilter): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    const environment = einvoiceEnvironmentOf(process.env);
    return this.transactions.withTransaction(async (context) => {
      await this.#authorize(context, known);
      if (environment === null) {
        return { environment: null, needs_attention_count: 0, items: [], next_cursor: null };
      }
      const rows = await this.reader.list(context, environment, { ...filter, limit: filter.limit + 1 });
      const page = rows.slice(0, filter.limit);
      const last = page[page.length - 1];
      return {
        environment,
        needs_attention_count: await this.reader.attentionCount(context, environment),
        items: page.map(einvoiceRowView),
        next_cursor: rows.length > filter.limit && last !== undefined ? encodeCursor(last.paidAtMs, last.topupId) : null,
      };
    });
  }

  async detail(sessionToken: string | undefined, topupId: string): Promise<JsonObject> {
    const known = await this.actor.precheck(sessionToken, { required: false });
    const environment = einvoiceEnvironmentOf(process.env);
    return this.transactions.withTransaction(async (context) => {
      await this.#authorize(context, known);
      const row = environment === null ? undefined : await this.reader.find(context, environment, topupId);
      if (row === undefined) {
        throw new AppError('EINVOICE_JOB_NOT_FOUND');
      }
      return einvoiceDetailView(row);
    });
  }

  async #authorize(context: TransactionContext, known: SessionLookup): Promise<void> {
    await setBusinessLockTimeout(context, this.#lockTimeoutMs);
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    await this.access.require(context, locked, FINANCE_PERMISSION_READ, await freshClockMs(context));
  }
}
