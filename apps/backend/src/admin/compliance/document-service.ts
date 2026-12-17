import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { IdempotencyExecutor } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { SessionLookup } from '../admin-auth/admin-session-repository';
import { AdminRights, AdminRightsReader } from '../admin-m12/admin-rights';
import { PROVISIONING_SCOPE_TYPE } from '../admin-provisioning/admin-provisioning-constants';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { ComplianceRepository } from './compliance-repository';
import { applicableTask, CalendarRepository } from './calendar-repository';
import { todayInVietnam } from './calendar-engine';
import { CLOSED, invalid } from './calendar-task';
import { CATEGORIES, DocumentCommand, parseDocument, READ_FILES, WRITE_FILES } from './document-input';
import { conflict, decide, documents, forbidden, history, insertFile, verifiedBytes } from './document-repository';

@Injectable()
export class DocumentService {
  constructor(
    private readonly actor: AdminSystemActor,
    private readonly rights: AdminRightsReader,
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly company: ComplianceRepository,
    private readonly calendar: CalendarRepository,
    private readonly audit: AuditWriter,
  ) {}

  async read(token: string | undefined, requestId: string, ref?: { id: string; version: number; mode: string }) {
    const known = await this.actor.precheck(token, { required: false });
    return this.transactions.withTransaction(async (ctx) => {
      const rights = await this.rights.read(ctx, known);
      const full = rights.has('compliance.read');
      const rows = await documents(ctx, rights, ref?.id);
      if (ref) {
        const file = rows.find((row) => row.version === ref.version);
        if (!file) return forbidden();
        if (ref.mode === 'history') {
          rights.require('compliance.read');
          await this.record(ctx, requestId, rights, 'history', ref.id, ref.version);
          return { events: await history(ctx, ref.id) };
        }
        if (ref.mode === 'preview' && !['image/jpeg', 'image/png', 'application/xml'].includes(file.metadata.mime)) return invalid();
        const bytes = await verifiedBytes(ctx, file);
        await this.record(ctx, requestId, rights, ref.mode, ref.id, ref.version);
        return { data: bytes.toString('base64'), sha256: file.sha256 };
      }
      await this.record(ctx, requestId, rights, 'list', 'documents', null);
      const write = full && rights.has(WRITE_FILES);
      const company = write ? await this.company.read(ctx) : undefined;
      const tasks = company ? (await this.calendar.tasks(ctx)).filter((task) =>
        !CLOSED.includes(task.state) && task.rule.grants.every((g) => rights.has(g)) && applicableTask(task, company)) : [];
      return {
        full, write, approve: full && rights.has('compliance.approve'), today: todayInVietnam(rights.nowMs),
        categories: Object.keys(CATEGORIES).filter((c) => CATEGORIES[c].every((g) => rights.has(g))),
        files: rows.map((row) => full ? row : {
          id: row.id, version: row.version, latest: row.latest, metadata: { ...row.metadata, note: '' },
          category: row.category, state: row.state, created: row.created, size: row.size, sha256: row.sha256,
          due: row.due, paid: row.paid, settlement: row.settlement,
        }),
        tasks: tasks.map((t) => ({ key: t.key, revision: t.revision, title: t.rule.title + ' · ' + t.period, payment: t.rule.payment })),
      };
    });
  }

  private async authorize(ctx: TransactionContext, known: SessionLookup, change: DocumentCommand) {
    const rights = await this.rights.read(ctx, known);
    rights.require('compliance.read');
    rights.require(READ_FILES);
    rights.require(change.kind === 'decision' ? 'compliance.approve' : WRITE_FILES);
    await this.calendar.lock(ctx);
    const previous = change.id ? (await documents(ctx, rights, change.id))[0] : undefined;
    if (change.id && !previous) return forbidden();
    const key = change.kind === 'upload' ? change.task : previous?.task;
    const task = key ? (await this.calendar.tasks(ctx)).find((t) => t.key === key) : undefined;
    if (key && !task) return forbidden();
    const grants = new Set(task?.rule.grants);
    if (change.kind === 'upload') {
      for (const group of [change.category, change.metadata.sensitivity]) {
        for (const grant of CATEGORIES[group]) grants.add(grant);
      }
    }
    for (const grant of grants) rights.require(grant);
    return { rights, previous, task, grants: [...grants] };
  }

  async save(token: string | undefined, csrf: unknown, key: string | readonly string[] | undefined, requestId: string, raw: unknown) {
    const known = await this.actor.precheck(token, { required: true, header: csrf });
    await this.transactions.withTransaction(async (ctx) => {
      const rights = await this.rights.read(ctx, known);
      rights.require('compliance.read');
      rights.require(READ_FILES);
      if (!rights.has(WRITE_FILES) && !rights.has('compliance.approve')) forbidden();
    });
    const change = await parseDocument(raw);
    const action = change.kind === 'decision' ? change.decision.toLowerCase() : 'upload';
    const logicalRequest = change.kind === 'decision' ? change : {
      id: change.id, version: change.version, category: change.category, task: change.task, revision: change.revision,
      assigned: change.assigned, metadata: change.metadata, payment: change.payment, sha256: change.sha256,
    };
    return this.executor.execute({
      scopeType: PROVISIONING_SCOPE_TYPE, scopeId: known.userId, operationId: 'admin.documents.' + action + '.v1',
      idempotencyKey: key, logicalRequest,
      replay: {
        kind: 'sensitive',
        authorize: async (ctx, guard) => {
          await this.authorize(ctx, known, change);
          if (guard.actor_user_id !== known.userId) return forbidden();
          return true;
        },
      },
    }, async (ctx) => {
      const { rights, previous, task, grants } = await this.authorize(ctx, known, change);
      if (previous && previous.version !== change.version) return conflict();
      if (task && (CLOSED.includes(task.state) || !applicableTask(task, await this.company.read(ctx)))) return invalid();
      const id = change.id || randomUUID();
      const version = change.kind === 'upload' ? change.version + 1 : change.version;
      if (change.kind === 'upload') {
        if (task && change.revision !== task.revision) return conflict();
        if (previous && (previous.task !== change.task || previous.category !== change.category ||
            previous.metadata.sensitivity !== change.metadata.sensitivity)) return invalid();
        if (change.assigned) {
          const member = await ctx.query("SELECT 1 FROM app.admin_memberships WHERE user_id = $1 AND status = 'ACTIVE' AND admin_role = 'ADMIN'", [change.assigned]);
          if (!member.rowCount) return invalid();
        }
        await insertFile(ctx, change, id, grants, rights.actorId);
      } else {
        if (!previous || previous.state !== 'PENDING') return conflict();
        if (task && task.profile !== previous.profile) return conflict();
        if (change.decision === 'APPROVED') {
          await verifiedBytes(ctx, previous);
          if (previous.category === 'PAYMENT' && task?.rule.payment) {
            const next = { ...task, revision: task.revision + 1, receipt: previous.ref, payment: previous.settlement };
            await this.calendar.append(ctx, next, rights.actorId);
            await this.audit.append(ctx, {
              requestId, actorId: rights.actorId, actorType: rights.role, action: 'admin.compliance.payment.v1',
              resourceType: 'compliance_calendar', resourceId: task.key, resourceVersion: next.revision, outcome: 'SUCCESS',
            });
          }
        }
        await decide(ctx, change, rights.actorId);
      }
      await this.record(ctx, requestId, rights, action, id, version);
      return { status: 200, payload: { id, version }, replayGuard: { actor_user_id: known.userId } };
    });
  }

  private record(ctx: TransactionContext, requestId: string, rights: AdminRights, action: string, id: string, version: number | null) {
    return this.audit.append(ctx, {
      requestId, actorId: rights.actorId, actorType: rights.role, action: 'admin.documents.' + action + '.v1',
      resourceType: 'company_document', resourceId: id, resourceVersion: version, outcome: 'SUCCESS',
    });
  }
}
