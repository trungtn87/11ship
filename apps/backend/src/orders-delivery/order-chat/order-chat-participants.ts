import { Injectable } from '@nestjs/common';
import { TERMINAL_STATES } from '../delivery/delivery-constants';
import { DeliveryRepository, DeliveryRow } from '../delivery/delivery-repository';
import { DriverRepository } from '../driver/driver-repository';
import { ENDED_STATUSES, OrderStatus } from '../orders/order-constants';
import { OrderRepository, OrderRow } from '../orders/order-repository';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ChatRoomType } from './order-chat-constants';

export interface ChatRoom {
  readonly type: ChatRoomType;
  readonly id: string;
  readonly shopId: string | null;
  readonly customerUserId: string | null;
  readonly customerName: string | null;
  readonly shopName: string;
  readonly open: boolean;
}

export interface ChatSeat {
  readonly room: ChatRoom;
  readonly mayRead: boolean;
  readonly maySend: boolean;
}

export interface ChatRecipient {
  readonly userId: string;
  readonly app: 'FOOD' | 'SHIP';
  readonly targetType: 'ORDER' | 'DELIVERY';
  readonly targetId: string;
}

export const orderIsOpen = (status: string): boolean => !ENDED_STATUSES.includes(status as OrderStatus);
export const deliveryIsOpen = (state: string): boolean => !(TERMINAL_STATES as readonly string[]).includes(state);

const orderRoom = (o: OrderRow): ChatRoom => ({ type: 'ORDER', id: o.orderId, shopId: o.shopId, customerUserId: o.customerUserId, customerName: o.recipientName, shopName: o.shopName, open: orderIsOpen(o.status) });
const directRoom = (d: DeliveryRow): ChatRoom => ({
  type: 'DIRECT',
  id: d.deliveryId,
  shopId: d.shopId,
  customerUserId: d.source === 'CUSTOMER' ? d.requestedBy : null,
  customerName: d.market ? 'Người mua' : d.source === 'CUSTOMER' ? d.shopName : null,
  shopName: d.shopName,
  open: deliveryIsOpen(d.state),
});

@Injectable()
export class OrderChatParticipants {
  constructor(
    private readonly orders: OrderRepository,
    private readonly deliveries: DeliveryRepository,
    private readonly shops: ShopRepository,
    private readonly drivers: DriverRepository,
  ) {}

  async orderRoom(context: TransactionContext, orderId: string): Promise<ChatRoom | undefined> {
    const order = await this.orders.findById(context, orderId);
    return order === undefined ? undefined : orderRoom(order);
  }

  async directRoom(context: TransactionContext, deliveryId: string): Promise<ChatRoom | undefined> {
    const delivery = await this.deliveries.findById(context, deliveryId);
    return delivery === undefined || (delivery.source !== 'DIRECT' && delivery.source !== 'CUSTOMER') ? undefined : directRoom(delivery);
  }

  async customerSeat(context: TransactionContext, userId: string, orderId: string): Promise<ChatSeat | undefined> {
    const order = await this.orders.findOfCustomer(context, orderId, userId);
    return order === undefined ? undefined : { room: orderRoom(order), mayRead: true, maySend: orderIsOpen(order.status) };
  }

  async customerDirectSeat(context: TransactionContext, userId: string, deliveryId: string): Promise<ChatSeat | undefined> {
    const delivery = await this.deliveries.findOfCustomer(context, deliveryId, userId);
    return delivery === undefined || delivery.source !== 'CUSTOMER' ? undefined : { room: directRoom(delivery), mayRead: true, maySend: deliveryIsOpen(delivery.state) };
  }

  async shopOrderSeat(context: TransactionContext, shopId: string, orderId: string): Promise<ChatSeat | undefined> {
    const order = await this.orders.findOfShop(context, orderId, shopId);
    return order === undefined ? undefined : { room: orderRoom(order), mayRead: true, maySend: orderIsOpen(order.status) };
  }

  async shopDirectSeat(context: TransactionContext, shopId: string, deliveryId: string): Promise<ChatSeat | undefined> {
    const delivery = await this.deliveries.findById(context, deliveryId);
    if (delivery === undefined || delivery.source !== 'DIRECT' || delivery.shopId !== shopId) {
      return undefined;
    }
    return { room: directRoom(delivery), mayRead: true, maySend: deliveryIsOpen(delivery.state) };
  }

  async shipperSeat(context: TransactionContext, driverId: string, deliveryId: string): Promise<ChatSeat | undefined> {
    const delivery = await this.deliveries.findById(context, deliveryId);
    if (delivery === undefined) {
      return undefined;
    }
    const mine = (await this.deliveries.listAssignments(context, deliveryId)).filter((a) => a.driverId === driverId);
    if (mine.length === 0) {
      return undefined;
    }
    let room: ChatRoom;
    if (delivery.source === 'ORDER') {
      const order = delivery.orderId === null ? undefined : await this.orders.findById(context, delivery.orderId);
      if (order === undefined) {
        return undefined;
      }
      room = orderRoom(order);
    } else {
      room = directRoom(delivery);
    }
    const holds = mine.some((a) => a.status === 'ACTIVE') && deliveryIsOpen(delivery.state);
    const finished = mine.some((a) => a.status === 'COMPLETED' || a.status === 'FAILED');
    return { room, mayRead: holds || (finished && !room.open), maySend: holds && room.open };
  }

  async recipients(context: TransactionContext, room: ChatRoom, excludeUserId: string): Promise<ChatRecipient[]> {
    const out: ChatRecipient[] = [];
    if (room.customerUserId !== null) {
      out.push({ userId: room.customerUserId, app: 'FOOD', targetType: room.type === 'ORDER' ? 'ORDER' : 'DELIVERY', targetId: room.id });
    }
    if (room.shopId !== null) {
      const owner = await this.shops.ownerUserIdOfShop(context, room.shopId);
      if (owner !== undefined) {
        out.push({ userId: owner, app: 'FOOD', targetType: room.type === 'ORDER' ? 'ORDER' : 'DELIVERY', targetId: room.id });
      }
    }
    const running = room.type === 'ORDER' ? (await this.deliveries.listOfOrder(context, room.id)).filter((d) => deliveryIsOpen(d.state)) : [];
    const holders = room.type === 'ORDER' ? running : [await this.deliveries.findById(context, room.id)].filter((d): d is DeliveryRow => d !== undefined);
    for (const delivery of holders) {
      const active = await this.deliveries.findActiveAssignment(context, delivery.deliveryId);
      const driver = active === undefined ? undefined : await this.drivers.findById(context, active.driverId);
      if (driver !== undefined && (driver.status === 'ACTIVE' || driver.status === 'CLOSING')) {
        out.push({ userId: driver.userId, app: 'SHIP', targetType: 'DELIVERY', targetId: delivery.deliveryId });
      }
    }
    return out.filter((r) => r.userId !== excludeUserId);
  }
}
