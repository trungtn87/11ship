import { Module } from '@nestjs/common';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { TopupInvoiceBuyers } from './topup-invoice-buyers';

@Module({
  imports: [TransactionModule],
  providers: [SystemSettingsRepository, SystemSettingsReader, TopupInvoiceBuyers],
  exports: [TopupInvoiceBuyers],
})
export class InvoiceBuyerModule {}
