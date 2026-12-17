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
import { documents, validateEvidence } from './document-repository';
import { READ_FILES } from './document-input';
import { CATALOG } from './calendar-catalog';
import { applicability, official, Rule, schedule, todayInVietnam } from './calendar-engine';
import { activeMilestone, applicableTask, CalendarRepository, reconcile } from './calendar-repository';
import { APPROVAL, CLOSED, Command, initial, invalid, NEXT, transition } from './calendar-task';

const MANAGE = 'compliance.manage';
const APPROVE = 'compliance.approve';
const CONFIGURE = 'compliance.rules.manage';

function permitted(rights: AdminRights, rule: Rule) {
  return rule.grants.every((grant) => rights.has(grant));
}

@Injectable()
export class CalendarService {
  constructor(
    private readonly actor: AdminSystemActor,
    private readonly rights: AdminRightsReader,
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly company: ComplianceRepository,
    private readonly calendar: CalendarRepository,
    private readonly audit: AuditWriter,
  ) {}

  async read(token: string | undefined, requestId: string, simulation?: string, summary = false) {
    const known = await this.actor.precheck(token, { required: false });
    return this.transactions.withTransaction(async (context) => {
      const rights = await this.rights.read(context, known);
      rights.require('compliance.read');
      await this.calendar.lock(context);
      const snapshot = await this.company.read(context);
      const today = todayInVietnam(rights.nowMs);
      const rules = (await this.calendar.rules(context)).filter((r) => permitted(rights, r));
      const visible = official(snapshot) ? (await this.calendar.tasks(context)).filter((t) =>
        permitted(rights, t.rule) && (CLOSED.includes(t.state) || applicableTask(t, snapshot))) : [];
      const alerts = official(snapshot) ? await this.calendar.alerts(context, rights.actorId, visible, rules, today) : [];
      await this.record(context, requestId, rights, summary ? 'admin.compliance.summary.v1' : 'admin.compliance.calendar.v1', 'calendar', snapshot.version);
      if (summary) return { today, count: alerts.length, overdue: alerts.filter((a) => a.deadline < today).length };
      const files = rights.has(READ_FILES) ? await documents(context, rights, undefined, true) : [];
      const history = await this.calendar.history(context, visible.map((t) => t.key));
      const model = simulation ? { ...snapshot, status: 'REGISTERED', profile: { ...snapshot.profile, registered_on: simulation } } : snapshot;
      const year = Number((simulation ?? today).slice(0, 4));
      return {
        today, can_approve: rights.has(APPROVE), official: official(snapshot), alerts, can_configure: rights.has(CONFIGURE), can_manage: rights.has(MANAGE),
        rules: rules.map((rule) => {
          const applies = applicability(rule, model);
          const preview = simulation && applies !== 'NOT_APPLICABLE' ? schedule(rule, model, year) : [];
          return { ...rule, applies, preview };
        }),
        tasks: visible.map((task) => ({
          ...task,
          files: files.filter((f) => f.task === task.key && f.profile === task.profile && f.state === 'APPROVED')
            .map((f) => ({ ref: f.ref, category: f.category, title: f.metadata.title + ' · v' + f.version })),
          history: history.filter((h) => h.key === task.key),
          next: !applicableTask(task, snapshot) ? [] : NEXT[task.state].filter((state) => rights.has(APPROVAL.includes(state) ? APPROVE : MANAGE)),
        })),
      };
    });
  }

  private async authorize(context: TransactionContext, known: SessionLookup, change: Command) {
    const rights = await this.rights.read(context, known);
    rights.require('compliance.read');
    const rule = CATALOG.find((r) => r.code === change.code);
    if (!rule || !permitted(rights, rule)) throw new AppError('ADMIN_FORBIDDEN');
    if (change.kind === 'configure') rights.require(CONFIGURE);
    if (change.kind === 'event') rights.require(MANAGE);
    if (change.kind === 'transition') rights.require(APPROVAL.includes(change.state) ? APPROVE : MANAGE);
    return rights;
  }

  async save(token: string | undefined, csrf: unknown, key: string | readonly string[] | undefined, requestId: string, change: Command) {
    const known = await this.actor.precheck(token, { required: true, header: csrf });
    const operationId = 'admin.compliance.' + change.kind + '.v1';
    return this.executor.execute({
      scopeType: PROVISIONING_SCOPE_TYPE, scopeId: known.userId, operationId, idempotencyKey: key, logicalRequest: change,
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
      const today = todayInVietnam(rights.nowMs);
      const rules = await this.calendar.rules(context);
      const rule = rules.find((r) => r.code === change.code);
      if (!rule) return invalid();
      let version = change.version;
      if (change.kind === 'configure' || change.kind === 'event') {
        if (rule.version !== version) throw new AppError('VERSION_CONFLICT');
        const company = await this.company.read(context);
        if (change.kind === 'configure') {
          const { assignee, lead, reminders } = change;
          version++;
          await this.calendar.configure(context, { ...rule, assignee, lead, reminders, version }, rights.actorId);
          await this.calendar.refresh(context, company, today);
        } else {
          if (!official(company) || !rule.verified || !['EVENT', 'REQUEST'].includes(rule.cycle) ||
              applicability(rule, company) !== 'APPLICABLE') return invalid();
          const row = schedule(rule, company, Number(change.date.slice(0, 4)), change.date)[0];
          if (!row) return invalid();
          const task = initial(rule, row.period, row.anchor, company.version);
          await this.calendar.append(context, task, rights.actorId);
          await this.calendar.notify(context, [task], rules, today);
          version = task.revision;
        }
      } else {
        const task = (await this.calendar.tasks(context)).find((t) => t.key === change.key && t.rule.code === rule.code);
        if (!task || !permitted(rights, task.rule)) throw new AppError('ADMIN_FORBIDDEN');
        const company = await this.company.read(context);
        if (!applicableTask(task, company)) return invalid();
        if (task.revision !== version) throw new AppError('VERSION_CONFLICT');
        if (change.kind === 'read') {
          if (activeMilestone(task, today, rules) !== change.milestone) return invalid();
          await this.calendar.acknowledge(context, rights.actorId, task, change.milestone);
        } else {
          if (task.payment !== change.payment || task.receipt !== change.receipt) rights.require(APPROVE);
          const next = transition(task, change, today, rights.actorId);
          await validateEvidence(context, rights, task, next);
          await this.calendar.append(context, next, rights.actorId);
          const updated = reconcile(next, company);
          if (updated !== next) await this.calendar.append(context, updated, null);
          await this.calendar.notify(context, [updated], rules, today);
          version = updated.revision;
        }
      }
      await this.record(context, requestId, rights, operationId, 'key' in change ? change.key : rule.code, version);
      return { status: 200, payload: { version }, replayGuard: { actor_user_id: known.userId } };
    });
  }

  private record(context: TransactionContext, requestId: string, rights: AdminRights, action: string, id: string, version: number) {
    return this.audit.append(context, {
      requestId, actorId: rights.actorId, actorType: rights.role, action, resourceType: 'compliance_calendar',
      resourceId: id, resourceVersion: version || null, outcome: 'SUCCESS',
    });
  }
}
