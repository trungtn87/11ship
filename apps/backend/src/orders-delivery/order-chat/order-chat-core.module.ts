import { Module } from '@nestjs/common';
import { DeliveryReadModule } from '../delivery/delivery-read.module';
import { DriverModule } from '../driver/driver.module';
import { OrdersCoreModule } from '../orders/orders-core.module';
import { ShopModule } from '../../merchants/shop/shop.module';
import { OrderChatParticipants } from './order-chat-participants';
import { OrderChatRepository } from './order-chat-repository';

@Module({
  imports: [OrdersCoreModule, DeliveryReadModule, ShopModule, DriverModule],
  providers: [OrderChatParticipants, OrderChatRepository],
  exports: [OrderChatParticipants, OrderChatRepository],
})
export class OrderChatCoreModule {}
