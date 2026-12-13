import { randomUUID } from 'node:crypto';
import { NotFoundException, Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { AdminRequest, AdminTransport, Csrf, StatusResponse } from '../admin-shippers/admin-shipper.controller';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { parseAdminAction, parseAdminListQuery, parseNoQuery, parseOrderId, parseReasonBody } from '../../orders-delivery/orders/order-validation';
import { parseHoldBody, parsePageQuery, parseSendBody } from '../../orders-delivery/order-chat/order-chat-validation';
import { AdminOrderChatService } from './admin-order-chat-service';
import { AdminOrderService } from './admin-order-service';

@Controller('admin/orders')
export class AdminOrderController {
  readonly #transport: AdminTransport;

  constructor(
    private readonly orders: AdminOrderService,
    private readonly chat: AdminOrderChatService,
    limiter: AdminLimiter,
    @Inject(ADMIN_AUTH_CONFIG) config: AdminAuthConfig,
  ) {
    this.#transport = new AdminTransport(limiter, config);
  }

  @Get()
  async list(@Query() query: unknown, @Req() request: AdminRequest) {
    const token = this.#transport.read(request);
    return { data: await this.orders.list(token, parseAdminListQuery(query)) };
  }

  @Get(':order_id')
  async detail(@Param('order_id') id: string, @Query() query: unknown, @Req() request: AdminRequest) {
    const token = this.#transport.read(request);
    parseNoQuery(query);
    return { data: await this.orders.detail(token, parseOrderId(id)) };
  }

  @Post(':order_id/actions/:action')
  @HttpCode(200)
  async act(
    @Param('order_id') id: string,
    @Param('action') action: string,
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: Csrf,
    @Headers('idempotency-key') key: Csrf,
  ) {
    const token = await this.#transport.write(request);
    const name = parseAdminAction(action);
    const orderId = parseOrderId(id);
    const input = parseReasonBody(body);
    const outcome = await this.orders.action(name, token, csrf, orderId, { expectedVersion: input.expectedVersion, reason: input.reason }, key, { requestId: request.requestId ?? randomUUID() });
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Get(':order_id/chat')
  async chatRead(@Param('order_id') id: string, @Query() query: unknown, @Req() request: AdminRequest) {
    const token = this.#transport.read(request);
    return { data: await this.chat.read(token, 'ORDER', parseOrderId(id), parsePageQuery(query)) };
  }

  @Post(':order_id/chat')
  @HttpCode(201)
  async chatSend(@Param('order_id') id: string, @Body() body: unknown, @Req() request: AdminRequest, @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf) {
    const token = await this.#transport.write(request);
    return { data: await this.chat.send(token, csrf, 'ORDER', parseOrderId(id), parseSendBody(body), key) };
  }

  @Get(':order_id/chat-hold')
  async holdState(@Param('order_id') id: string, @Query() query: unknown, @Req() request: AdminRequest) {
    const token = this.#transport.read(request);
    parseNoQuery(query);
    return { data: await this.chat.holdState(token, 'ORDER', parseOrderId(id)) };
  }

  @Post(':order_id/chat-hold/:change')
  @HttpCode(200)
  async hold(
    @Param('order_id') id: string,
    @Param('change') change: string,
    @Body() body: unknown,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: StatusResponse,
    @Headers('x-csrf-token') csrf: Csrf,
    @Headers('idempotency-key') key: Csrf,
  ) {
    const token = await this.#transport.write(request);
    const input = parseHoldBody(body);
    const meta = { requestId: request.requestId ?? randomUUID() };
    const orderId = parseOrderId(id);
    const outcome = change === 'place' ? await this.chat.placeHold(token, csrf, 'ORDER', orderId, input.reason, key, meta) : change === 'release' ? await this.chat.releaseHold(token, csrf, 'ORDER', orderId, input.reason, key, meta) : undefined;
    if (outcome === undefined) {
      throw new NotFoundException();
    }
    response.status(outcome.status);
    return { data: outcome.payload };
  }
}
