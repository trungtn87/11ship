import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { AppError } from '../../platform/common/app-errors';
import { IdempotencyExecutor } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminRights, AdminRightsReader } from '../admin-m12/admin-rights';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { exportFile, exportInput, mayExport, mayReport, periodInput, reportPeriod, snapshot } from './report-model';
import { readFigures } from './report-reader';

@Injectable()
export class ComplianceReportService {
  constructor(
    private readonly actor: AdminSystemActor,
    private readonly rights: AdminRightsReader,
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly audit: AuditWriter,
  ) {}

  async read(token: string | undefined, requestId: string, query: unknown) {
    const known = await this.actor.precheck(token, { required: false });
    return this.transactions.withTransaction(async (ctx) => {
      const rights = await this.rights.read(ctx, known);
      if (!mayReport(rights)) throw new AppError('ADMIN_FORBIDDEN');
      const report = await this.build(ctx, rights, periodInput(query));
      await this.log(ctx, rights, requestId, report, 'view');
      return { ...report, can_export: mayExport(rights), generated_at: new Date(rights.nowMs).toISOString() };
    });
  }

  async export(token: string | undefined, csrf: unknown, key: string | readonly string[] | undefined, requestId: string, raw: unknown) {
    const known = await this.actor.precheck(token, { required: true, header: csrf });
    const command = exportInput(raw);
    const authorize = async (ctx: TransactionContext) => {
      const rights = await this.rights.read(ctx, known);
      if (!mayExport(rights)) throw new AppError('ADMIN_FORBIDDEN');
      return rights;
    };
    return this.executor.execute({
      scopeType: PROVISIONING_SCOPE_TYPE, scopeId: known.userId, operationId: 'admin.compliance.export.v1',
      idempotencyKey: key, logicalRequest: command,
      replay: {
        kind: 'sensitive',
        authorize: async (ctx, guard) => {
          if (guard.actor_user_id !== known.userId) throw new AppError('ADMIN_SESSION_INVALID');
          await authorize(ctx);
          return true;
        },
      },
    }, async (ctx) => {
      const rights = await authorize(ctx);
      const report = await this.build(ctx, rights, command);
      const data = exportFile(report, command, new Date(rights.nowMs).toISOString());
      await this.log(ctx, rights, requestId, report, command.format);
      return { status: 200, payload: { data }, replayGuard: { actor_user_id: known.userId } };
    });
  }

  private async build(ctx: TransactionContext, rights: AdminRights, input: ReturnType<typeof periodInput>) {
    const { from, to, start, until } = reportPeriod(input, rights.nowMs);
    return snapshot(from, to, await readFigures(ctx, start, until));
  }

  private log(ctx: TransactionContext, rights: AdminRights, requestId: string, report: ReturnType<typeof snapshot>, action: string) {
    return this.audit.append(ctx, {
      requestId, actorId: rights.actorId, actorType: rights.role, action: 'admin.compliance.report.' + action + '.v1',
      resourceType: 'compliance_report', resourceId: report.fingerprint, outcome: 'SUCCESS',
      metadata: { from_day: report.from, to_day: report.to },
    });
  }
}
