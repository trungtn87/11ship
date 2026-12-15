import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { SepayTransferEvent } from './sepay-event';

export type InboxState = 'RECEIVED' | 'CREDITED' | 'NEEDS_ADMIN' | 'IGNORED' | 'LINKED';

export const RECOVERABLE_HOLD_REASONS: readonly string[] = ['AUTO_TOPUP_DISABLED', 'AUTO_TOPUP_NOT_CONFIGURED'];

export interface InboxRowByIdentity {
  readonly inboxId: string;
  readonly state: InboxState;
  readonly reason: string | null;
}

export interface InboxQueueRow {
  readonly inboxId: string;
  readonly receivedAtMs: number;
  readonly transactionAtIso: string;
  readonly gateway: string;
  readonly accountLast4: string;
  readonly accountNumber: string;
  readonly transferAmountVnd: number;
  readonly code: string | null;
  readonly referenceCode: string;
  readonly reason: string | null;
  readonly content: string;
}

interface InboxEventRow {
  webhook_event_id: string | null;
  sepay_transaction_uuid: string | null;
  gateway: string;
  account_number: string;
  transfer_type: 'in' | 'out';
  transfer_amount_vnd: string;
  transaction_text: string;
  transaction_at_iso: string;
  code: string | null;
  content: string;
  reference_code: string;
}

interface QueueDbRow {
  inbox_id: string;
  received_ms: string;
  transaction_at_iso: string;
  gateway: string;
  account_last4: string;
  account_number: string;
  transfer_amount_vnd: string;
  code: string | null;
  reference_code: string;
  reason_code: string | null;
  content: string;
}

@Injectable()
export class SepaySettlementRepository {
  async insertReceived(context: TransactionContext, event: SepayTransferEvent, inboxId: string): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.sepay_transfer_inbox
         (inbox_id, webhook_event_id, sepay_transaction_uuid, gateway, account_number, transfer_type, transfer_amount_vnd, transaction_at,
          code, content, reference_code, state, reason_code, topup_request_id, received_at, processed_at)
       VALUES ($1::uuid, $2::bigint, $3::uuid, $4, $5, $6, $7::bigint, $8::timestamptz, $9, $10, $11,
               'RECEIVED', NULL, NULL, date_trunc('milliseconds', clock_timestamp()), NULL)
       ON CONFLICT DO NOTHING`,
      [
        inboxId,
        event.webhookEventId === null ? null : event.webhookEventId.toString(),
        event.sepayTransactionUuid,
        event.gateway,
        event.accountNumber,
        event.transferType,
        event.transferAmountVnd.toString(),
        event.transactionAtIso,
        event.code,
        event.content,
        event.referenceCode,
      ],
    );
    return result.rowCount === 1;
  }

  async findByIdentity(context: TransactionContext, event: SepayTransferEvent): Promise<InboxRowByIdentity | undefined> {
    const result = await context.query<{ inbox_id: string; state: InboxState; reason_code: string | null }>(
      `SELECT inbox_id::text AS inbox_id, state, reason_code FROM app.sepay_transfer_inbox
        WHERE ($1::bigint IS NOT NULL AND webhook_event_id = $1::bigint)
           OR ($2::uuid IS NOT NULL AND sepay_transaction_uuid = $2::uuid)
           OR (reference_code <> '' AND account_number = $3 AND reference_code = $4 AND transfer_amount_vnd = $5::bigint AND transaction_at = $6::timestamptz)
        ORDER BY received_at LIMIT 1`,
      [
        event.webhookEventId === null ? null : event.webhookEventId.toString(),
        event.sepayTransactionUuid,
        event.accountNumber,
        event.referenceCode,
        event.transferAmountVnd.toString(),
        event.transactionAtIso,
      ],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : { inboxId: row.inbox_id, state: row.state, reason: row.reason_code };
  }

  async listRecoverable(context: TransactionContext, limit: number): Promise<string[]> {
    const result = await context.query<{ inbox_id: string }>(
      `SELECT inbox_id::text AS inbox_id FROM app.sepay_transfer_inbox
        WHERE state = 'RECEIVED' AND reason_code = ANY($1::text[])
        ORDER BY received_at, inbox_id LIMIT $2::int`,
      [RECOVERABLE_HOLD_REASONS as string[], limit],
    );
    return result.rows.map((row) => row.inbox_id);
  }

  async claimRecoverable(context: TransactionContext, inboxId: string): Promise<SepayTransferEvent | undefined> {
    const result = await context.query<InboxEventRow>(
      `UPDATE app.sepay_transfer_inbox SET state = 'RECEIVED'
        WHERE inbox_id = $1::uuid AND state = 'RECEIVED' AND reason_code = ANY($2::text[])
        RETURNING webhook_event_id::text AS webhook_event_id, sepay_transaction_uuid::text AS sepay_transaction_uuid, gateway, account_number,
                  transfer_type, transfer_amount_vnd::text AS transfer_amount_vnd,
                  to_char(transaction_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') AS transaction_text,
                  to_char(transaction_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS') || '+07:00' AS transaction_at_iso,
                  code, content, reference_code`,
      [inboxId, RECOVERABLE_HOLD_REASONS as string[]],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toEvent(row);
  }

  async finish(context: TransactionContext, inboxId: string, state: InboxState, reasonCode: string | null, topupRequestId: string | null): Promise<void> {
    const result = await context.query(
      `UPDATE app.sepay_transfer_inbox
          SET state = $2::varchar, reason_code = $3::varchar, topup_request_id = $4::uuid,
              processed_at = CASE WHEN $2::varchar = 'RECEIVED' THEN NULL ELSE date_trunc('milliseconds', clock_timestamp()) END
        WHERE inbox_id = $1::uuid`,
      [inboxId, state, reasonCode, topupRequestId],
    );
    if (result.rowCount !== 1) {
      throw new Error('SePay inbox row missing for its own event');
    }
  }

  async linkManualConfirmation(context: TransactionContext, input: { accountNumber: string; referenceCode: string; amountVnd: bigint; requestId: string }): Promise<number> {
    const result = await context.query(
      `UPDATE app.sepay_transfer_inbox i
          SET state = 'LINKED', reason_code = 'ADMIN_CONFIRMED', topup_request_id = $4::uuid,
              processed_at = date_trunc('milliseconds', clock_timestamp())
        WHERE i.state IN ('RECEIVED', 'NEEDS_ADMIN') AND i.reference_code = $2 AND i.transfer_amount_vnd = $3::bigint
          AND i.account_number = $1`,
      [input.accountNumber, input.referenceCode, input.amountVnd.toString(), input.requestId],
    );
    return result.rowCount ?? 0;
  }

  async lockTransfer(context: TransactionContext, accountNumber: string, referenceCode: string, amountVnd: string): Promise<void> {
    if (referenceCode === '') {
      return;
    }
    await context.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`sepay-transfer|${accountNumber}|${referenceCode}|${amountVnd}`]);
  }

  async peekRecoverable(context: TransactionContext, inboxId: string): Promise<SepayTransferEvent | undefined> {
    const result = await context.query<InboxEventRow>(
      `SELECT webhook_event_id::text AS webhook_event_id, sepay_transaction_uuid::text AS sepay_transaction_uuid, gateway, account_number,
              transfer_type, transfer_amount_vnd::text AS transfer_amount_vnd,
              to_char(transaction_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') AS transaction_text,
              to_char(transaction_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS') || '+07:00' AS transaction_at_iso,
              code, content, reference_code
         FROM app.sepay_transfer_inbox
        WHERE inbox_id = $1::uuid AND state = 'RECEIVED' AND reason_code = ANY($2::text[])`,
      [inboxId, RECOVERABLE_HOLD_REASONS as string[]],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toEvent(row);
  }

  async findSettledSibling(context: TransactionContext, event: SepayTransferEvent, inboxId: string): Promise<string | undefined> {
    if (event.referenceCode === '') {
      return undefined;
    }
    const result = await context.query<{ topup_request_id: string }>(
      `SELECT topup_request_id::text AS topup_request_id FROM app.sepay_transfer_inbox
        WHERE state IN ('CREDITED', 'LINKED') AND inbox_id <> $1::uuid AND topup_request_id IS NOT NULL
          AND lower(gateway) = lower($2) AND account_number = $3 AND reference_code = $4 AND transfer_amount_vnd = $5::bigint
        ORDER BY received_at LIMIT 1`,
      [inboxId, event.gateway, event.accountNumber, event.referenceCode, event.transferAmountVnd.toString()],
    );
    return result.rows[0]?.topup_request_id;
  }

  async linkSettledSiblings(context: TransactionContext, event: SepayTransferEvent, settledInboxId: string, requestId: string): Promise<number> {
    if (event.referenceCode === '') {
      return 0;
    }
    const result = await context.query(
      `UPDATE app.sepay_transfer_inbox
          SET state = 'LINKED', reason_code = 'ALREADY_RECORDED', topup_request_id = $5::uuid,
              processed_at = date_trunc('milliseconds', clock_timestamp())
        WHERE state IN ('RECEIVED', 'NEEDS_ADMIN') AND inbox_id <> $1::uuid
          AND lower(gateway) = lower($6) AND account_number = $2 AND reference_code = $3 AND transfer_amount_vnd = $4::bigint`,
      [settledInboxId, event.accountNumber, event.referenceCode, event.transferAmountVnd.toString(), requestId, event.gateway],
    );
    return result.rowCount ?? 0;
  }

  async listNeedsAdmin(context: TransactionContext, limit: number): Promise<InboxQueueRow[]> {
    const result = await context.query<QueueDbRow>(
      `SELECT inbox_id::text AS inbox_id, (extract(epoch FROM received_at) * 1000)::bigint::text AS received_ms,
              to_char(transaction_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS') || '+07:00' AS transaction_at_iso,
              gateway, right(account_number, 4) AS account_last4, account_number, transfer_amount_vnd::text AS transfer_amount_vnd, code, reference_code, reason_code, content
         FROM app.sepay_transfer_inbox WHERE state = 'NEEDS_ADMIN'
         ORDER BY received_at, inbox_id LIMIT $1::int`,
      [limit],
    );
    return result.rows.map((row) => ({
      inboxId: row.inbox_id,
      receivedAtMs: Number(row.received_ms),
      transactionAtIso: row.transaction_at_iso,
      gateway: row.gateway,
      accountLast4: row.account_last4,
      accountNumber: row.account_number,
      transferAmountVnd: Number(row.transfer_amount_vnd),
      code: row.code,
      referenceCode: row.reference_code,
      reason: row.reason_code,
      content: row.content,
    }));
  }

  async dismissNeedsAdmin(context: TransactionContext, inboxId: string, reasonCode: string): Promise<{ previousReason: string | null } | undefined> {
    const before = await context.query<{ reason_code: string | null }>(
      `SELECT reason_code FROM app.sepay_transfer_inbox WHERE inbox_id = $1::uuid AND state = 'NEEDS_ADMIN'`,
      [inboxId],
    );
    const previous = before.rows[0];
    if (previous === undefined) {
      return undefined;
    }
    const result = await context.query(
      `UPDATE app.sepay_transfer_inbox SET state = 'IGNORED', reason_code = $2::varchar, processed_at = date_trunc('milliseconds', clock_timestamp())
        WHERE inbox_id = $1::uuid AND state = 'NEEDS_ADMIN'`,
      [inboxId, reasonCode],
    );
    return result.rowCount === 1 ? { previousReason: previous.reason_code } : undefined;
  }
}

function toEvent(row: InboxEventRow): SepayTransferEvent {
  return {
    webhookEventId: row.webhook_event_id === null ? null : Number(row.webhook_event_id),
    sepayTransactionUuid: row.sepay_transaction_uuid,
    gateway: row.gateway,
    transactionAtIso: row.transaction_at_iso,
    transactionDateText: row.transaction_text,
    accountNumber: row.account_number,
    code: row.code,
    content: row.content,
    transferType: row.transfer_type,
    transferAmountVnd: Number(row.transfer_amount_vnd),
    referenceCode: row.reference_code,
  };
}
