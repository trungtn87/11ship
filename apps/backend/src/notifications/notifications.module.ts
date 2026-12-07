import { OutboxModule } from '../platform/outbox/outbox.module';
import { AuditModule } from '../platform/audit/audit.module';
import { OpsCoreModule } from '../admin/ops/ops-core.module';
import { BusinessFinanceRepository } from '../admin/business-dashboard/finance-repository';
import { DynamicModule, Module } from '@nestjs/common';
import { OrderChatCoreModule } from '../orders-delivery/order-chat/order-chat-core.module';
import { OrdersCoreModule } from '../orders-delivery/orders/orders-core.module';
import { DeliveryReadModule } from '../orders-delivery/delivery/delivery-read.module';
import { ShipperLocationModule } from '../orders-delivery/delivery/shipper-location.module';
import { DriverModule } from '../orders-delivery/driver/driver.module';
import { FeedbackReadModule } from '../orders-delivery/feedback/feedback-read.module';
import { ShopModule } from '../merchants/shop/shop.module';
import { WalletModule } from '../finance/wallet/wallet.module';
import { NotificationRecipients } from './notification-recipients';
import { ShippingEligibilityModule } from '../orders-delivery/shipping-policy/shipping-eligibility.module';
import { TransactionModule } from '../platform/transaction/transaction.module';
import { NotificationController } from './notification.controller';
import { NotificationEventService } from './notification-event-service';
import { NotificationInboxService } from './notification-inbox-service';
import { NotificationsReadModule } from './notifications-read.module';
import { NotificationRetention, NotificationRuntime } from './notification-runtime';
import { NotificationSignal } from './notification-signal';
import { PushDispatcher } from './push-dispatcher';
import { ReminderBatcher } from './reminder-batcher';

/**
 * M08: the account's inbox, settings and push link (routes under /v1/notifications) and the background worker (outbox consumer, reminder batching, push
 * sending, retention). `auth` must be the very same object AppModule passes to its imports. The push provider is the real FCM client when the operator
 * configured it, and an explicit "not configured" provider otherwise (every push is then recorded as skipped, never as sent). The Administration routes
 * are wired with the other Admin routes and use the exports below.
 */
@Module({})
export class NotificationsModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: NotificationsModule,
      imports: [auth, AuditModule, OpsCoreModule, OutboxModule, TransactionModule, ShippingEligibilityModule, NotificationsReadModule, ShopModule, DriverModule, WalletModule, DeliveryReadModule, ShipperLocationModule, OrdersCoreModule, OrderChatCoreModule, FeedbackReadModule],
      controllers: [NotificationController],
      providers: [BusinessFinanceRepository,
        NotificationRecipients,
        NotificationSignal,
        NotificationEventService,
        NotificationInboxService,
        ReminderBatcher,
        PushDispatcher,
        NotificationRetention,
        NotificationRuntime,
      ],
      exports: [NotificationRuntime, NotificationEventService, PushDispatcher, ReminderBatcher, NotificationRetention],
    };
  }
}
