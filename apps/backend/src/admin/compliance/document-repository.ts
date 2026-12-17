import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AdminRights } from '../admin-m12/admin-rights';
import { invalid, Task } from './calendar-task';
import { DocumentCommand, READ_FILES, settlement, Upload } from './document-input';
import { digest } from './document-file';

export interface DocumentRow {
  id: string;
  version: number;
  latest: number;
  category: string;
  task: string;
  revision: number | null;
  profile: number | null;
  grants: string[];
  assigned: string;
  metadata: Upload['metadata'];
  sha256: string;
  size: number;
  due: string | null;
  paid: string | null;
  uploader: string;
  created: Date;
  state: string;
  reviewer: string | null;
  decided: Date | null;
  reason: string | null;
}

export function forbidden(): never {
  throw new AppError('ADMIN_FORBIDDEN');
}

export function conflict(): never {
  throw new AppError('VERSION_CONFLICT');
}

export async function documents(ctx: TransactionContext, rights: AdminRights, id?: string, linked = false) {
  rights.require(READ_FILES);
  const full = rights.has('compliance.read');
  const result = await ctx.query<DocumentRow>(
    `WITH files AS (
       SELECT document_id AS id, version, max(version) OVER (PARTITION BY document_id) AS latest,
         category, task_key, revision, grants, assigned_to, metadata, sha256, octet_length(content) AS size,
         due_vnd::text AS due, paid_vnd::text AS paid, uploaded_by AS uploader, created_at AS created
       FROM app.company_documents WHERE ($1::uuid IS NULL OR document_id = $1)
         AND (NOT $2::boolean OR task_key IS NOT NULL)
     )
     SELECT f.id, f.version, f.latest, f.category, f.revision, f.grants, f.metadata, f.sha256, f.size, f.due, f.paid, f.uploader, f.created,
       coalesce(f.task_key, '') AS task, t.profile_version AS profile, coalesce(f.assigned_to::text, '') AS assigned,
       coalesce(d.decision, 'PENDING') AS state, d.reason, d.actor_id AS reviewer, d.decided_at AS decided
     FROM files f LEFT JOIN app.company_document_decisions d ON d.document_id = f.id AND d.version = f.version
       LEFT JOIN app.compliance_tasks t ON f.task_key = t.task_key AND f.revision = t.revision
     WHERE ($3::boolean OR (f.assigned_to = $4::uuid AND f.latest = f.version AND d.decision = 'APPROVED'))
       AND ($5::boolean OR f.grants <@ $6::text[])
       AND (NOT $2::boolean OR f.latest = f.version)
     ORDER BY f.created DESC, f.version DESC`,
    [id || null, linked, full, rights.actorId, rights.isSystem, rights.heldGrants()]);
  return result.rows.map((row) => ({
    ...row, ref: row.id + ':' + row.version,
    settlement: row.due && row.paid !== null ? settlement(row.due, row.paid) : '',
  }));
}

export async function verifiedBytes(ctx: TransactionContext, row: DocumentRow) {
  const result = await ctx.query<{ content: Buffer }>(
    'SELECT content FROM app.company_documents WHERE document_id = $1 AND version = $2', [row.id, row.version]);
  const bytes = result.rows[0]?.content;
  if (!bytes || digest(bytes) !== row.sha256) return conflict();
  return bytes;
}

export async function insertFile(ctx: TransactionContext, change: Upload, id: string, grants: string[], actor: string) {
  const result = await ctx.query(
    `INSERT INTO app.company_documents (document_id, version, category, task_key, revision, grants, assigned_to,
        metadata, due_vnd, paid_vnd, sha256, content, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
    [id, change.version + 1, change.category, change.task || null, change.revision, grants, change.assigned || null,
      change.metadata, change.payment?.due ?? null, change.payment?.paid ?? null, change.sha256, change.bytes, actor]);
  if (!result.rowCount) conflict();
}

export async function decide(ctx: TransactionContext, change: Exclude<DocumentCommand, Upload>, actor: string) {
  const result = await ctx.query(
    `INSERT INTO app.company_document_decisions (document_id, version, decision, reason, actor_id)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [change.id, change.version, change.decision, change.reason, actor]);
  if (!result.rowCount) conflict();
}

export async function history(ctx: TransactionContext, id: string) {
  return (await ctx.query(
    `SELECT action, actor_id AS actor, occurred_at AS at, resource_version::int AS version
     FROM app.audit_logs WHERE resource_type = 'company_document' AND resource_id = $1
     ORDER BY occurred_at DESC, audit_id DESC`, [id])).rows;
}

export async function validateEvidence(ctx: TransactionContext, rights: AdminRights, task: Task, next: Task) {
  if (task.payment !== next.payment || task.receipt !== next.receipt) return invalid();
  const closing = next.state === 'DONE';
  if (!closing && next.attachment === task.attachment && next.proof === task.proof) return;
  if (!(next.attachment || next.proof || next.receipt)) return;
  const rows = await documents(ctx, rights, undefined, true);
  for (const ref of new Set([next.proof, next.attachment, next.receipt].filter(Boolean))) {
    const file = rows.find((row) => row.ref === ref && row.task === task.key && row.profile === task.profile);
    if (!file || file.state !== 'APPROVED' || (ref === next.proof && file.category !== 'RECEIPT') ||
        (ref === next.receipt && (file.category !== 'PAYMENT' || file.settlement !== next.payment))) return invalid();
    await verifiedBytes(ctx, file);
  }
}
