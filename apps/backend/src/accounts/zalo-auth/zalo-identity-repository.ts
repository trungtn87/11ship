import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

@Injectable()
export class ZaloIdentityRepository {
  async findUserId(context: TransactionContext, digest: string): Promise<string | undefined> {
    const result = await context.query<{ user_id: string }>(`SELECT user_id FROM app.zalo_identities WHERE zalo_id_digest = $1`, [digest]);
    return result.rows[0]?.user_id;
  }

  async insertIfAbsent(context: TransactionContext, digest: string, userId: string): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.zalo_identities (zalo_id_digest, user_id) VALUES ($1, $2::uuid) ON CONFLICT DO NOTHING`,
      [digest, userId],
    );
    return result.rowCount === 1;
  }

  async deleteForUser(context: TransactionContext, userId: string): Promise<void> {
    await context.query(`DELETE FROM app.zalo_identities WHERE user_id = $1::uuid`, [userId]);
  }

  async revokeOldestBeyond(context: TransactionContext, userId: string, keep: number): Promise<void> {
    await context.query(
      `UPDATE app.sessions SET revoked_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE session_id IN (
          SELECT session_id FROM app.sessions
           WHERE user_id = $1::uuid AND auth_method = 'ZALO_MINIAPP' AND revoked_at IS NULL AND expires_at > clock_timestamp()
           ORDER BY created_at DESC, session_id DESC OFFSET $2::int)`,
      [userId, keep],
    );
  }

  async revokeDeviceSessions(context: TransactionContext, userId: string, deviceId: string): Promise<void> {
    await context.query(
      `UPDATE app.sessions SET revoked_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE user_id = $1::uuid AND device_id = $2 AND auth_method = 'ZALO_MINIAPP' AND revoked_at IS NULL`,
      [userId, deviceId],
    );
  }
}
