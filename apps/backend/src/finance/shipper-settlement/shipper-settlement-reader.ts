import { Injectable } from '@nestjs/common';
import { DeliveryRepository } from '../../orders-delivery/delivery/delivery-repository';
import { ComplaintRepository } from '../../orders-delivery/feedback/complaint-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';

@Injectable()
export class ShipperSettlementReader {
  constructor(private readonly deliveries: DeliveryRepository, private readonly complaints: ComplaintRepository) {}

  async hasActiveWork(context: TransactionContext, driverId: string): Promise<boolean> {
    return (await this.deliveries.countActiveOfDriver(context, driverId)) > 0 || (await this.deliveries.countOpenIncidentsOfDriver(context, driverId)) > 0;
  }

  async obligations(context: TransactionContext, driverId: string): Promise<{ activeWork: boolean; pendingFinance: boolean }> {
    return {
      activeWork: await this.hasActiveWork(context, driverId),
      pendingFinance: (await this.complaints.pendingFinanceOfDriver(context, driverId)) > 0,
    };
  }
}
