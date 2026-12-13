import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { ChatDoor, OrderChatService } from './order-chat-service';
import { parsePageQuery, parseRoomId, parseSendBody } from './order-chat-validation';

type Key = string | string[] | undefined;

function principalOf(request: AuthenticatedRequest): AuthPrincipal {
  if (request.auth === undefined) {
    throw new AppError('SESSION_INVALID');
  }
  return request.auth;
}

abstract class ChatRoutes {
  protected constructor(protected readonly chat: OrderChatService) {}

  protected async readRoom(request: AuthenticatedRequest, door: ChatDoor, id: string, query: unknown) {
    return { data: await this.chat.read(principalOf(request), door, parseRoomId(id), parsePageQuery(query)) };
  }

  protected async sendTo(request: AuthenticatedRequest, door: ChatDoor, id: string, body: unknown, key: Key) {
    return { data: await this.chat.send(principalOf(request), door, parseRoomId(id), parseSendBody(body), key) };
  }
}

@UseGuards(SessionAuthGuard)
@Controller('customers/me/orders/:order_id/chat')
export class CustomerOrderChatController extends ChatRoutes {
  constructor(chat: OrderChatService) {
    super(chat);
  }

  @Get()
  read(@Param('order_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.readRoom(request, 'CUSTOMER_ORDER', id, query);
  }

  @Post()
  @HttpCode(201)
  send(@Param('order_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return this.sendTo(request, 'CUSTOMER_ORDER', id, body, key);
  }
}

@UseGuards(SessionAuthGuard)
@Controller('customers/me/deliveries/:delivery_id/chat')
export class CustomerDeliveryChatController extends ChatRoutes {
  constructor(chat: OrderChatService) {
    super(chat);
  }

  @Get()
  read(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.readRoom(request, 'CUSTOMER_DIRECT', id, query);
  }

  @Post()
  @HttpCode(201)
  send(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return this.sendTo(request, 'CUSTOMER_DIRECT', id, body, key);
  }
}

@UseGuards(SessionAuthGuard)
@Controller('shop/me')
export class ShopOrderChatController extends ChatRoutes {
  constructor(chat: OrderChatService) {
    super(chat);
  }

  @Get('orders/:order_id/chat')
  readOrder(@Param('order_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.readRoom(request, 'SHOP_ORDER', id, query);
  }

  @Post('orders/:order_id/chat')
  @HttpCode(201)
  sendOrder(@Param('order_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return this.sendTo(request, 'SHOP_ORDER', id, body, key);
  }

  @Get('deliveries/:delivery_id/chat')
  readDirect(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.readRoom(request, 'SHOP_DIRECT', id, query);
  }

  @Post('deliveries/:delivery_id/chat')
  @HttpCode(201)
  sendDirect(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return this.sendTo(request, 'SHOP_DIRECT', id, body, key);
  }
}

@UseGuards(SessionAuthGuard)
@Controller('driver/deliveries/:delivery_id/chat')
export class ShipperOrderChatController extends ChatRoutes {
  constructor(chat: OrderChatService) {
    super(chat);
  }

  @Get()
  read(@Param('delivery_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.readRoom(request, 'SHIPPER_DELIVERY', id, query);
  }

  @Post()
  @HttpCode(201)
  send(@Param('delivery_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    return this.sendTo(request, 'SHIPPER_DELIVERY', id, body, key);
  }
}
