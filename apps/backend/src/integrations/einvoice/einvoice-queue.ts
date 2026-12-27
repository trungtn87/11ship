import { Injectable } from '@nestjs/common';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { UnqueuedTopup, WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceConfig } from './einvoice-config';
import { EinvoiceRepository, NewEinvoiceJob } from './einvoice-repository';

const QUEUE_LIMIT = 200;

@Injectable()
export class EinvoiceQueue {
  constructor(
    private readonly jobs: EinvoiceRepository,
    private readonly shipperTopups: WalletInvoiceSourceReader,
    private readonly shopTopups: ShopWalletInvoiceSourceReader,
  ) {}

  async enqueue(context: TransactionContext, config: EinvoiceConfig, sinceIso: string): Promise<void> {
    const shipper = await this.shipperTopups.unqueuedTopups(context, config.environment, sinceIso, QUEUE_LIMIT);
    const shop = await this.shopTopups.unqueuedTopups(context, config.environment, sinceIso, QUEUE_LIMIT);
    await this.jobs.insert(context, config, [...jobsOf('SHIPPER_TOPUP', shipper), ...jobsOf('SHOP_TOPUP', shop)]);
  }
}

function jobsOf(sourceKind: NewEinvoiceJob['sourceKind'], topups: readonly UnqueuedTopup[]): NewEinvoiceJob[] {
  return topups.map((topup) => ({ topupId: topup.topupId, sourceKind, amountVnd: topup.amountVnd, paidAtIso: topup.paidAtIso }));
}
