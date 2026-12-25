import { Injectable } from '@nestjs/common';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { UnqueuedTopup, WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { ShopInvoiceBuyerReader } from '../../merchants/shop/shop-invoice-buyer-reader';
import { DriverInvoiceBuyerReader } from '../../orders-delivery/driver/driver-invoice-buyer-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceConfig } from './einvoice-config';
import { EinvoiceRepository, NewEinvoiceJob } from './einvoice-repository';

const QUEUE_LIMIT = 200;

interface InvoiceBuyer {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
}

@Injectable()
export class EinvoiceQueue {
  constructor(
    private readonly jobs: EinvoiceRepository,
    private readonly shipperTopups: WalletInvoiceSourceReader,
    private readonly shopTopups: ShopWalletInvoiceSourceReader,
    private readonly drivers: DriverInvoiceBuyerReader,
    private readonly shops: ShopInvoiceBuyerReader,
  ) {}

  async enqueue(context: TransactionContext, config: EinvoiceConfig): Promise<void> {
    const shipper = await this.shipperTopups.unqueuedTopups(context, config.environment, config.enabledFromIso, QUEUE_LIMIT);
    const shop = await this.shopTopups.unqueuedTopups(context, config.environment, config.enabledFromIso, QUEUE_LIMIT);
    const drivers = await this.drivers.invoiceBuyers(context, shipper.map((topup) => topup.ownerId));
    const shops = await this.shops.invoiceBuyers(context, shop.map((topup) => topup.ownerId));
    await this.jobs.insert(context, config, [...jobsOf('SHIPPER_TOPUP', shipper, drivers), ...jobsOf('SHOP_TOPUP', shop, shops)]);
  }
}

function jobsOf(sourceKind: NewEinvoiceJob['sourceKind'], topups: readonly UnqueuedTopup[], buyers: readonly InvoiceBuyer[]): NewEinvoiceJob[] {
  const byId = new Map(buyers.map((buyer) => [buyer.id, buyer]));
  return topups.flatMap((topup) => {
    const buyer = byId.get(topup.ownerId);
    return buyer === undefined ? [] : [{ topupId: topup.topupId, sourceKind, amountVnd: topup.amountVnd, buyerName: buyer.name, buyerPhone: buyer.phone, paidAtIso: topup.paidAtIso }];
  });
}
