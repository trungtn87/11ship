import { Injectable } from '@nestjs/common';
import { InvoiceBuyer } from '../../finance/invoice-buyer/invoice-buyer';
import { TopupInvoiceBuyers } from '../../finance/invoice-buyer/topup-invoice-buyers';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { NewEinvoiceJob } from './einvoice-repository';

@Injectable()
export class EinvoiceBuyerSource {
  constructor(
    private readonly buyers: TopupInvoiceBuyers,
    private readonly shipperTopups: WalletInvoiceSourceReader,
    private readonly shopTopups: ShopWalletInvoiceSourceReader,
  ) {}

  async buyerOf(context: TransactionContext, sourceKind: NewEinvoiceJob['sourceKind'], topupId: string): Promise<InvoiceBuyer | undefined> {
    const shipper = sourceKind === 'SHIPPER_TOPUP';
    const requestId = await (shipper ? this.shipperTopups : this.shopTopups).requestIdOf(context, topupId);
    return requestId === undefined ? undefined : this.buyers.forRequest(context, shipper ? 'DRIVER' : 'SHOP', requestId);
  }
}
