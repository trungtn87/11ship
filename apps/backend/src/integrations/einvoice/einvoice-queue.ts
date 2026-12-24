import { Injectable } from '@nestjs/common';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { UnqueuedTopup, WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { ShopInvoiceBuyerReader } from '../../merchants/shop/shop-invoice-buyer-reader';
import { DriverInvoiceBuyerReader } from '../../orders-delivery/driver/driver-invoice-buyer-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { EinvoiceRepository, NewEinvoiceJob } from './einvoice-repository';

const QUEUE_LIMIT = 200;

@Injectable()
export class EinvoiceQueue {
  constructor(
    private readonly jobs: EinvoiceRepository,
    private readonly shipperTopups: WalletInvoiceSourceReader,
    private readonly shopTopups: ShopWalletInvoiceSourceReader,
    private readonly drivers: DriverInvoiceBuyerReader,
    private readonly shops: ShopInvoiceBuyerReader,
  ) {}

  async enqueue(context: TransactionContext, sinceIso: string): Promise<void> {
    await this.#add(context, 'SHIPPER_TOPUP', await this.shipperTopups.unqueuedTopups(context, sinceIso, QUEUE_LIMIT), (id) => this.drivers.invoiceBuyer(context, id));
    await this.#add(context, 'SHOP_TOPUP', await this.shopTopups.unqueuedTopups(context, sinceIso, QUEUE_LIMIT), (id) => this.shops.invoiceBuyer(context, id));
  }

  async #add(
    context: TransactionContext,
    sourceKind: NewEinvoiceJob['sourceKind'],
    topups: readonly UnqueuedTopup[],
    buyerOf: (ownerId: string) => Promise<{ readonly name: string; readonly phone: string } | null>,
  ): Promise<void> {
    for (const topup of topups) {
      const buyer = await buyerOf(topup.ownerId);
      if (buyer !== null) {
        await this.jobs.insert(context, { topupId: topup.topupId, sourceKind, amountVnd: topup.amountVnd, buyerName: buyer.name, buyerPhone: buyer.phone, paidAtIso: topup.paidAtIso });
      }
    }
  }
}
