import { randomUUID } from 'node:crypto';
import { TechnicalError } from '../common/app-errors';
import { TransactionContext } from '../transaction/transaction-context';
import { AuditEntry, prepareAuditEntry } from './audit-entry';

const INSERT_AUDIT_SQL = `
INSERT INTO app.audit_logs (
  audit_id, occurred_at, request_id, actor_type, actor_id, action,
  resource_type, resource_id, resource_version, outcome, reason_code, metadata
) VALUES (
  $1::uuid, date_trunc('milliseconds', clock_timestamp()), $2::uuid, $3, $4, $5,
  $6, $7, $8::bigint, $9, $10, $11::jsonb
)`;

export interface AuditWriterOptions {
  readonly idGenerator?: () => string;
}

export class AuditWriter {
  readonly #newId: () => string;

  constructor(options: AuditWriterOptions = {}) {
    this.#newId = options.idGenerator ?? randomUUID;
  }

  async append(context: TransactionContext, entry: AuditEntry): Promise<void> {
    const prepared = prepareAuditEntry(entry);

    const result = await context.query(INSERT_AUDIT_SQL, [
      this.#newId(),
      prepared.requestId,
      prepared.actorType,
      prepared.actorId,
      prepared.action,
      prepared.resourceType,
      prepared.resourceId,
      prepared.resourceVersion,
      prepared.outcome,
      prepared.reasonCode,
      prepared.metadataJson,
    ]);
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Audit row was not written');
    }
  }
}
