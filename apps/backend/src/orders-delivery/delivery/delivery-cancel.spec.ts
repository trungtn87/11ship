import { describe, expect, it, jest } from '@jest/globals';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CommissionHoldService } from '../../finance/wallet/commission-hold-service';
import { DeliveryCancel } from './delivery-cancel';
import { DeliveryRecorder } from './delivery-recorder';
import { AssignmentRow, DeliveryRepository, DeliveryRow } from './delivery-repository';

describe('Delivery cancellation when the commission cannot be returned', () => {
  it.each(['accepted', 'delivering'] as const)('aborts cancellation in %s before recording a successful refund', async (state) => {
    const context: TransactionContext = {
      isActive: true,
      query: async () => { throw new Error('Unexpected database query'); },
    };
    const assignment = { assignmentId: 'assignment', version: 3 } as AssignmentRow;
    const delivery = { deliveryId: 'delivery', source: 'ORDER', state } as DeliveryRow;
    const deliveries = {
      lockActiveAssignment: jest.fn<DeliveryRepository['lockActiveAssignment']>().mockResolvedValue(assignment),
      endAssignment: jest.fn<DeliveryRepository['endAssignment']>().mockResolvedValue(true),
      update: jest.fn<DeliveryRepository['update']>(),
      insertIncident: jest.fn<DeliveryRepository['insertIncident']>(),
    };
    const commission = {
      releaseCommission: jest.fn<CommissionHoldService['releaseCommission']>().mockResolvedValue({ kind: 'conflict' }),
    };
    const recorder = { record: jest.fn<DeliveryRecorder['record']>() };
    const service = new DeliveryCancel(
      deliveries as unknown as DeliveryRepository,
      recorder as unknown as DeliveryRecorder,
      commission as unknown as CommissionHoldService,
    );

    const result = state === 'accepted'
      ? service.cancel(context, { type: 'SHOP', userId: 'shop-owner' }, delivery, 'Customer request', 'request', true)
      : service.cancelAfterPickup(context, { type: 'CUSTOMER', userId: 'customer' }, delivery, 'Customer request', 'request');

    await expect(result).rejects.toThrow(new TechnicalError('internal', 'Commission hold was not releasable'));
    expect(commission.releaseCommission).toHaveBeenCalledTimes(1);
    expect(commission.releaseCommission).toHaveBeenCalledWith(context, assignment.assignmentId);
    expect(deliveries.update).not.toHaveBeenCalled();
    expect(deliveries.insertIncident).not.toHaveBeenCalled();
    expect(recorder.record).not.toHaveBeenCalled();
  });
});
