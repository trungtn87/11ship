import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { IdempotencyExecutor } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { AdminRights, AdminRightsReader } from '../admin-m12/admin-rights';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { ComplianceRepository } from './compliance-repository';
import { AFTER, applyChange, BEFORE, Change, FIELDS, planning } from './compliance-validation';
import { todayInVietnam } from './calendar-engine';
import { mayReport } from './report-model';
import { CalendarRepository } from './calendar-repository';

@Injectable()
export class ComplianceService {
  constructor(
    private readonly actor: AdminSystemActor,
    private readonly rights: AdminRightsReader,
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly repository: ComplianceRepository,
    private readonly calendar: CalendarRepository,
    private readonly audit: AuditWriter,
  ) {}

  async read(token: string | undefined, requestId: string, version?: number) {
    const known = await this.actor.precheck(token, { required: false });
    return this.transactions.withTransaction(async (context) => {
      const rights = await this.rights.read(context, known);
      rights.require('compliance.read');
      const snapshot = await this.repository.read(context, version);
      const fields = FIELDS.filter((field) => !field.grant || rights.has(field.grant));
      const profile = Object.fromEntries(fields.map(({ key }) => [key, snapshot.profile[key] ?? '']));
      const planned = planning(snapshot.status);
      const checklist = planned ? BEFORE : { ...BEFORE, ...AFTER };
      await this.record(context, requestId, rights, version ? 'admin.compliance.history.v1' : 'admin.compliance.read.v1', snapshot.version);
      return {
        version: snapshot.version, effective_at: snapshot.effective_at, status: snapshot.status, profile,
        fields, planning: planned, today: todayInVietnam(rights.nowMs),
        can_report: mayReport(rights),
        can_manage: version === undefined && rights.has('compliance.manage'),
        checklist: Object.entries(checklist).map(([key, label]) => ({
          key, label, done: snapshot.completed.includes(key), after: Object.hasOwn(AFTER, key),
        })),
      };
    });
  }

  private async authorize(context: TransactionContext, known: SessionLookup, change: Change) {
    const rights = await this.rights.read(context, known);
    rights.require('compliance.read');
    rights.require('compliance.manage');
    if (change.kind === 'edit') {
      for (const field of FIELDS) {
        if (field.grant && Object.hasOwn(change.patch, field.key)) rights.require(field.grant);
      }
    }
    return rights;
  }

  async save(token: string | undefined, csrf: unknown, key: string | readonly string[] | undefined, requestId: string, change: Change) {
    const known = await this.actor.precheck(token, { required: true, header: csrf });
    const operationId = change.kind === 'check' ? 'admin.compliance.check.v1' : 'admin.compliance.edit.v1';
    return this.executor.execute({
      scopeType: PROVISIONING_SCOPE_TYPE, scopeId: known.userId, operationId,
      idempotencyKey: key, logicalRequest: change,
      replay: {
        kind: 'sensitive',
        authorize: async (context, guard) => {
          await this.authorize(context, known, change);
          if (guard.actor_user_id !== known.userId) throw new AppError('ADMIN_SESSION_INVALID');
          return true;
        },
      },
    }, async (context) => {
      const rights = await this.authorize(context, known, change);
      await this.calendar.lock(context);
      const current = await this.repository.read(context);
      const next = applyChange(current, change, todayInVietnam(rights.nowMs));
      await this.repository.append(context, known.userId, next);
      if (change.kind === 'edit') await this.calendar.refresh(context, next, todayInVietnam(rights.nowMs));
      await this.record(context, requestId, rights, operationId, next.version);
      return { status: 200, payload: { version: next.version }, replayGuard: { actor_user_id: known.userId } };
    });
  }

  private record(context: TransactionContext, requestId: string, rights: AdminRights, action: string, version: number) {
    return this.audit.append(context, {
      requestId, actorId: rights.actorId, actorType: rights.role, action,
      resourceType: 'company_profile', resourceId: 'company', resourceVersion: version || null, outcome: 'SUCCESS',
    });
  }
}
