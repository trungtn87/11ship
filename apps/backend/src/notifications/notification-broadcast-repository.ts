import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CUSTOMER_ROLE } from '../accounts/auth/auth-constants';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { BroadcastAudience, BroadcastBody } from './notification-broadcast-validation';
import { NotificationApp } from './notification-constants';

const ROLES: Record<BroadcastAudience, readonly string[]> = {
  ALL: ['DRIVER', 'SHOP', CUSTOMER_ROLE],
  SHIPPER: ['DRIVER'],
  SHOP_OWNER: ['SHOP'],
  CUSTOMER: [CUSTOMER_ROLE],
};

// Keep preview and send on the same account and role predicate. Early registrations are not app accounts.
const ELIGIBLE = `
  u.account_scope = 'APP_USER' AND u.status = 'ACTIVE' AND u.locked_at IS NULL
  AND u.delete_requested_at IS NULL AND u.anonymized_at IS NULL
  AND EXISTS (
    SELECT 1 FROM app.user_roles r WHERE r.user_id = u.user_id AND r.role = ANY($1::text[])
  )`;

export interface BroadcastProgress {
  readonly broadcast_id: string;
  readonly request_hash: string;
  readonly started_at: string;
  readonly last_user_id: string | null;
  readonly recipient_count: number;
  readonly completed: boolean;
}

@Injectable()
export class NotificationBroadcastRepository {
  async count(context: TransactionContext, audience: BroadcastAudience): Promise<number> {
    const result = await context.query<{ count: number }>(`
      SELECT count(*)::int AS count FROM app.users u WHERE ${ELIGIBLE}`, [ROLES[audience]]);
    return result.rows[0]!.count;
  }

  async begin(context: TransactionContext, actor: string, key: string, hash: string, input: BroadcastBody): Promise<void> {
    await context.query(`
      INSERT INTO app.notification_broadcasts (broadcast_id, actor_user_id, idempotency_key, request_hash, audience, title)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (actor_user_id, idempotency_key) DO NOTHING`,
    [randomUUID(), actor, key, hash, input.audience, input.title]);
  }

  async lock(context: TransactionContext, actor: string, key: string): Promise<BroadcastProgress> {
    const result = await context.query<BroadcastProgress>(`
      SELECT broadcast_id, request_hash, started_at::text, last_user_id, recipient_count, completed_at IS NOT NULL AS completed
        FROM app.notification_broadcasts WHERE actor_user_id = $1 AND idempotency_key = $2 FOR UPDATE`, [actor, key]);
    return result.rows[0]!;
  }

  async recipients(context: TransactionContext, audience: BroadcastAudience, progress: BroadcastProgress, limit: number) {
    // In current M08, customers and shop owners receive notifications in FOOD. Only ALL can match both apps.
    // For those accounts, use their last FOOD/SHIP login at the start of the broadcast, even if that session has since ended.
    const result = await context.query<{ user_id: string; app: NotificationApp }>(`
      SELECT u.user_id, CASE
        WHEN $5 = 'SHIPPER' THEN 'SHIP'
        WHEN $5 <> 'ALL' THEN 'FOOD'
        WHEN NOT EXISTS (SELECT 1 FROM app.user_roles r WHERE r.user_id = u.user_id AND r.role = 'DRIVER') THEN 'FOOD'
        WHEN NOT EXISTS (SELECT 1 FROM app.user_roles r WHERE r.user_id = u.user_id AND r.role IN ('SHOP', 'CUSTOMER')) THEN 'SHIP'
        ELSE COALESCE((SELECT s.app FROM app.sessions s
                       WHERE s.user_id = u.user_id AND s.app IN ('FOOD', 'SHIP') AND s.created_at <= $3::timestamptz
                       ORDER BY s.created_at DESC, s.session_id DESC LIMIT 1), 'SHIP')
        END AS app
        FROM app.users u WHERE ${ELIGIBLE} AND ($2::uuid IS NULL OR u.user_id > $2::uuid)
          AND u.created_at <= $3::timestamptz
        ORDER BY u.user_id LIMIT $4 FOR SHARE OF u`,
    [ROLES[audience], progress.last_user_id, progress.started_at, limit, audience]);
    return result.rows;
  }

  async advance(context: TransactionContext, id: string, lastUser: string | null, count: number, completed: boolean): Promise<void> {
    await context.query(`
      UPDATE app.notification_broadcasts
         SET last_user_id = $2, recipient_count = $3, completed_at = CASE WHEN $4 THEN clock_timestamp() END
       WHERE broadcast_id = $1`, [id, lastUser, count, completed]);
  }
}
