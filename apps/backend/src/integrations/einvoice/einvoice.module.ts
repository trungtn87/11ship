import { Module } from '@nestjs/common';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { ShopInvoiceBuyerReader } from '../../merchants/shop/shop-invoice-buyer-reader';
import { DriverInvoiceBuyerReader } from '../../orders-delivery/driver/driver-invoice-buyer-reader';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { EINVOICE_CLIENT, HttpEinvoiceClient } from './einvoice-client';
import { EinvoiceQueue } from './einvoice-queue';
import { EinvoiceRepository } from './einvoice-repository';
import { EinvoiceSweeper } from './einvoice-sweeper';
import { EinvoiceService } from './einvoice.service';

@Module({
  imports: [TransactionModule],
  providers: [WalletInvoiceSourceReader, ShopWalletInvoiceSourceReader, DriverInvoiceBuyerReader, ShopInvoiceBuyerReader, EinvoiceRepository, EinvoiceQueue, EinvoiceService, EinvoiceSweeper, { provide: EINVOICE_CLIENT, useClass: HttpEinvoiceClient }],
})
export class EinvoiceModule {}
