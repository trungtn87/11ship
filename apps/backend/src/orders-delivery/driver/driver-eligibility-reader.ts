import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DriverOnboardingState, DriverStatus, OwnerDriverEligibility } from './driver-types';

const ONBOARDING_STATE_OF: Readonly<Record<DriverStatus, DriverOnboardingState>> = Object.freeze({
  PENDING: 'PENDING_APPROVAL',
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
  CLOSING: 'CLOSING',
  CLOSED: 'CLOSED',
});

@Injectable()
export class DriverEligibilityReader {
  async ownerDriverEligibility(context: TransactionContext, userId: string): Promise<OwnerDriverEligibility> {
    const result = await context.query<{ status: DriverStatus }>(
      `SELECT status
         FROM app.drivers
        WHERE user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return { onboarding: 'NOT_STARTED', selectable: false };
    }
    return { onboarding: ONBOARDING_STATE_OF[row.status], selectable: row.status !== 'CLOSED' };
  }

  async driverIdOf(context: TransactionContext, userId: string): Promise<string | undefined> {
    const result = await context.query<{ driver_id: string }>('SELECT driver_id FROM app.drivers WHERE user_id = $1::uuid', [userId]);
    return result.rows[0]?.driver_id;
  }

  async hasProfile(context: TransactionContext, userId: string): Promise<boolean> {
    const result = await context.query('SELECT 1 FROM app.drivers WHERE user_id = $1::uuid LIMIT 1', [userId]);
    return result.rows.length > 0;
  }
}
