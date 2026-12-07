import { DynamicModule, Module } from '@nestjs/common';
import { DeliveryCoreModule } from '../delivery/delivery-core.module';
import { OpsCoreModule } from '../../admin/ops/ops-core.module';
import { OrdersCoreModule } from '../orders/orders-core.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { OrderChatCoreModule } from './order-chat-core.module';
import { OrderChatRetention, OrderChatRuntime } from './order-chat-retention';
import { OrderChatService } from './order-chat-service';

@Module({})
export class OrderChatServiceModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: OrderChatServiceModule,
      imports: [auth, TransactionModule, OutboxModule, OrdersCoreModule, DeliveryCoreModule.register(auth), OrderChatCoreModule, OpsCoreModule],
      providers: [OrderChatService, OrderChatRetention, OrderChatRuntime],
      exports: [OrderChatService, OrderChatRetention, OrderChatCoreModule],
    };
  }
}
