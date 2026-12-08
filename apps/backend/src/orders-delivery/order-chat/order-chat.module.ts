import { DynamicModule, Module } from '@nestjs/common';
import { CustomerDeliveryChatController, CustomerOrderChatController, ShipperOrderChatController, ShopOrderChatController } from './order-chat.controller';
import { OrderChatServiceModule } from './order-chat-service.module';

@Module({})
export class OrderChatModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: OrderChatModule,
      imports: [auth, OrderChatServiceModule.register(auth)],
      controllers: [CustomerOrderChatController, CustomerDeliveryChatController, ShipperOrderChatController, ShopOrderChatController],
    };
  }
}
