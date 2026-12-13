import { TransactionContext } from '../../platform/transaction/transaction-context';

export type CommissionAdjustmentRequest = {
  readonly adjustmentId: string;
  readonly complaintId: string;
  readonly driverId: string;
  readonly assignmentId: string;
  readonly direction: 'REFUND_TO_SHIPPER' | 'CHARGE_TO_SHIPPER';
  readonly amountVnd: number;
  readonly actorUserId: string;
};

export type CommissionAdjustmentResult = { readonly kind: 'POSTED' } | { readonly kind: 'INSUFFICIENT_BALANCE' } | { readonly kind: 'UNAVAILABLE' };

export interface CommissionAdjustmentPort {
  readonly integrated: boolean;
  post(context: TransactionContext, request: CommissionAdjustmentRequest): Promise<CommissionAdjustmentResult>;
}

export const COMMISSION_ADJUSTMENT_PORT = Symbol('COMMISSION_ADJUSTMENT_PORT');
