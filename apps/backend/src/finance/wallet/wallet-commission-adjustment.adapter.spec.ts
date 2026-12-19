import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { WalletAdjustmentService } from './wallet-adjustment-service';
import { WalletCommissionAdjustmentAdapter } from './wallet-commission-adjustment.adapter';

const context = {} as TransactionContext;
const request = (direction: 'CHARGE_TO_SHIPPER' | 'REFUND_TO_SHIPPER') => ({ adjustmentId: 'a1', complaintId: 'c1', driverId: 'd1', assignmentId: 's1', direction, amountVnd: 1000, actorUserId: 'u1' });

function rig(feeEnabled: boolean, untilMs?: number) {
  const posted: unknown[] = [];
  const service = { post: async (_context: unknown, input: unknown) => (posted.push(input), { kind: 'POSTED', adjustmentId: 'x', replay: false }) } as unknown as WalletAdjustmentService;
  const window = new ShipperFreeWindow({ shipperFeeEnabled: feeEnabled, shipperFree: untilMs === undefined ? undefined : { untilMs } } as never);
  return { adapter: new WalletCommissionAdjustmentAdapter(service, window), posted };
}

describe('commission adjustment while the shipper fee is free', () => {
  it('OFF: the charge direction is refused with an existing error code and nothing is posted, on the first post and on a retry alike', async () => {
    const { adapter, posted } = rig(false);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(adapter.post(context, request('CHARGE_TO_SHIPPER'))).rejects.toMatchObject({ code: 'ADMIN_ACTION_NOT_ALLOWED' });
    }
    await expect(adapter.post(context, request('CHARGE_TO_SHIPPER'))).rejects.toBeInstanceOf(AppError);
    expect(posted).toEqual([]);
  });

  it('OFF: the refund direction still posts', async () => {
    const { adapter, posted } = rig(false);
    await expect(adapter.post(context, request('REFUND_TO_SHIPPER'))).resolves.toEqual({ kind: 'POSTED' });
    expect(posted).toHaveLength(1);
  });

  it('ON inside a SHIPPER_FREE_UNTIL window: the charge is refused as well', async () => {
    const { adapter, posted } = rig(true, Date.now() + 3_600_000);
    await expect(adapter.post(context, request('CHARGE_TO_SHIPPER'))).rejects.toMatchObject({ code: 'ADMIN_ACTION_NOT_ALLOWED' });
    expect(posted).toEqual([]);
  });

  it('ON with no window or an ended window: the old behaviour, the charge posts', async () => {
    for (const { adapter, posted } of [rig(true), rig(true, Date.now() - 1000)]) {
      await expect(adapter.post(context, request('CHARGE_TO_SHIPPER'))).resolves.toEqual({ kind: 'POSTED' });
      expect(posted).toHaveLength(1);
    }
  });
});
