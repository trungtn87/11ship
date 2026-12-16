import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { Snapshot } from './compliance-validation';

@Injectable()
export class ComplianceRepository {
  async read(context: TransactionContext, version?: number): Promise<Snapshot> {
    const result = await context.query<Snapshot>(
      `SELECT version, status, profile, completed,
              to_char(effective_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS effective_at
       FROM app.company_profile_history WHERE ($1::int IS NULL OR version = $1)
       ORDER BY version DESC LIMIT 1`, [version ?? null]);
    if (version !== undefined && !result.rows.length) throw new AppError('ADMIN_INPUT_INVALID');
    return result.rows[0] ?? { version: 0, status: 'PLANNED', profile: {}, completed: [], effective_at: null };
  }

  async append(context: TransactionContext, actor: string, next: Snapshot): Promise<void> {
    const result = await context.query(
      `INSERT INTO app.company_profile_history (version, changed_by, status, profile, completed)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (version) DO NOTHING`,
      [next.version, actor, next.status, next.profile, next.completed]);
    if (result.rowCount !== 1) throw new AppError('VERSION_CONFLICT');
  }
}
