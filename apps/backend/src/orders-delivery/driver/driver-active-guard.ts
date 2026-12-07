import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DriverStatus } from './driver-types';

export interface ActiveDriver {
  readonly driverId: string;
}

@Injectable()
export class DriverActiveGuard {
  async requireDriverActive(context: TransactionContext, userId: string): Promise<ActiveDriver> {
    const result = await context.query<{ driver_id: string; status: DriverStatus }>(
      `SELECT driver_id, status
         FROM app.drivers
        WHERE user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    switch (row.status) {
      case 'ACTIVE':
        return { driverId: row.driver_id };
      case 'PENDING':
        throw new AppError('DRIVER_PENDING_APPROVAL');
      case 'SUSPENDED':
      case 'CLOSING':
      case 'CLOSED':
        throw new AppError('ROLE_NOT_AVAILABLE');
      default:
        throw new TechnicalError('internal', 'Unexpected driver status');
    }
  }
}
