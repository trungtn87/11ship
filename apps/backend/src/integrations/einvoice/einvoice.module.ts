import { Module } from '@nestjs/common';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { ShopWalletInvoiceSourceReader } from '../../finance/shop-wallet/shop-wallet-invoice-source-reader';
import { WalletInvoiceSourceReader } from '../../finance/wallet/wallet-invoice-source-reader';
import { TopupInvoiceBuyers } from '../../finance/invoice-buyer/topup-invoice-buyers';
import { DriverNameReader } from '../../orders-delivery/driver/driver-name-reader';
import { ShopNameReader } from '../../merchants/shop/shop-name-reader';
import { OpsCoreModule } from '../../admin/ops/ops-core.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { EinvoiceAccountSource } from './einvoice-account';
import { EinvoiceAdminWriter } from './einvoice-admin-writer';
import { EinvoiceAdminReader } from './einvoice-admin-reader';
import { EinvoiceAttentionNotifier } from './einvoice-attention-notifier';
import { EinvoiceBuyerSource } from './einvoice-buyer-source';
import { EINVOICE_CLIENT, HttpEinvoiceClient } from './einvoice-client';
import { EinvoiceConnectionCheck } from './einvoice-connection-check';
import { EinvoiceQueue } from './einvoice-queue';
import { EinvoiceRepository } from './einvoice-repository';
import { EinvoiceSweeper } from './einvoice-sweeper';
import { EinvoiceService } from './einvoice.service';

@Module({
  imports: [TransactionModule, OpsCoreModule],
  providers: [SystemSettingsRepository, SystemSettingsReader, EinvoiceAccountSource, EinvoiceConnectionCheck, WalletInvoiceSourceReader, ShopWalletInvoiceSourceReader, TopupInvoiceBuyers, EinvoiceBuyerSource, EinvoiceAttentionNotifier, EinvoiceAdminReader, EinvoiceAdminWriter, DriverNameReader, ShopNameReader, EinvoiceRepository, EinvoiceQueue, EinvoiceService, EinvoiceSweeper, { provide: EINVOICE_CLIENT, useClass: HttpEinvoiceClient }],
  exports: [EinvoiceConnectionCheck, EinvoiceAdminReader, EinvoiceAdminWriter, WalletInvoiceSourceReader, ShopWalletInvoiceSourceReader, EINVOICE_CLIENT],
})
export class EinvoiceModule {}
