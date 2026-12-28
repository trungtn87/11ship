import { Module } from '@nestjs/common';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { NotificationRepository } from '../../notifications/notification-repository';
import { NotificationPushQueue } from '../../notifications/notification-push-queue';
import { MarketAlerts } from './market-alerts';

@Module({
  imports: [TransactionModule],
  providers: [MarketAlerts, NotificationRepository, NotificationPushQueue],
  exports: [MarketAlerts],
})
export class MarketAlertsModule {}
