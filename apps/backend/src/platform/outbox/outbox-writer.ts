import { randomUUID } from 'node:crypto';
import { TechnicalError } from '../common/app-errors';
import { TransactionContext } from '../transaction/transaction-context';
import { EventId, OutboxEventInput, prepareOutboxEvent } from './outbox-event';

const INSERT_OUTBOX_SQL = `
WITH clock AS (
  SELECT date_trunc('milliseconds', clock_timestamp()) AS sampled_at
)
INSERT INTO app.outbox_events (
  event_id, event_type, event_schema_version, resource_type, resource_id, resource_version,
  occurred_at, payload, status, attempt_count, available_at, locked_at, lock_token,
  published_at, last_error_code
)
SELECT $1::uuid, $2::varchar, $3::smallint, $4::varchar, $5::varchar, $6::bigint,
       clock.sampled_at, $7::jsonb, 'PENDING', 0, clock.sampled_at, NULL, NULL, NULL, NULL
  FROM clock`;

export interface OutboxWriterOptions {
  readonly idGenerator?: () => string;
}

export class OutboxWriter {
  readonly #newId: () => string;

  constructor(options: OutboxWriterOptions = {}) {
    this.#newId = options.idGenerator ?? randomUUID;
  }

  async append(context: TransactionContext, event: OutboxEventInput): Promise<EventId> {
    const prepared = prepareOutboxEvent(event);
    const eventId = this.#newId();

    const result = await context.query(INSERT_OUTBOX_SQL, [
      eventId,
      prepared.eventType,
      prepared.eventSchemaVersion,
      prepared.resourceType,
      prepared.resourceId,
      prepared.resourceVersion,
      prepared.payloadJson,
    ]);
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Outbox event was not written');
    }
    return eventId;
  }
}
