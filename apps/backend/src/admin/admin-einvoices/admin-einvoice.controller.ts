import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { AdminRequest, AdminTransport, Csrf, StatusResponse } from '../admin-shippers/admin-shipper.controller';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { parseFinanceId, parseNoFinanceQuery } from '../../finance/finance-access/finance-access-validation';
import { AdminEinvoiceActions } from './admin-einvoice-actions';
import { parseRecheckBody, parseRecordBody, parseResendBody } from './admin-einvoice-action-validation';
import { AdminEinvoiceService } from './admin-einvoice-service';
import { parseAdminEinvoiceListQuery } from './admin-einvoice-validation';

@Controller('admin/finance/einvoices')
export class AdminEinvoiceController {
  readonly #transport: AdminTransport;

  constructor(
    private readonly invoices: AdminEinvoiceService,
    private readonly actions: AdminEinvoiceActions,
    limiter: AdminLimiter,
    @Inject(ADMIN_AUTH_CONFIG) config: AdminAuthConfig,
  ) {
    this.#transport = new AdminTransport(limiter, config);
  }

  @Get()
  async list(@Query() query: unknown, @Req() request: AdminRequest) {
    const token = this.#transport.read(request);
    return { data: await this.invoices.list(token, parseAdminEinvoiceListQuery(query)) };
  }

  @Get(':topup_id')
  async detail(@Param('topup_id') topupId: string, @Query() query: unknown, @Req() request: AdminRequest) {
    const token = this.#transport.read(request);
    parseNoFinanceQuery(query);
    return { data: await this.invoices.detail(token, parseFinanceId(topupId)) };
  }

  @Post(':topup_id/recheck')
  @HttpCode(200)
  async recheck(@Param('topup_id') topupId: string, @Body() body: unknown, @Req() req: AdminRequest, @Res({ passthrough: true }) res: StatusResponse, @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf) {
    const token = await this.#transport.write(req);
    const outcome = await this.actions.recheck(token, csrf, parseFinanceId(topupId), parseRecheckBody(body), key, { requestId: req.requestId ?? randomUUID() });
    res.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post(':topup_id/resend')
  @HttpCode(200)
  async resend(@Param('topup_id') topupId: string, @Body() body: unknown, @Req() req: AdminRequest, @Res({ passthrough: true }) res: StatusResponse, @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf) {
    const token = await this.#transport.write(req);
    const outcome = await this.actions.resend(token, csrf, parseFinanceId(topupId), parseResendBody(body), key, { requestId: req.requestId ?? randomUUID() });
    res.status(outcome.status);
    return { data: outcome.payload };
  }

  @Post(':topup_id/record')
  @HttpCode(200)
  async record(@Param('topup_id') topupId: string, @Body() body: unknown, @Req() req: AdminRequest, @Res({ passthrough: true }) res: StatusResponse, @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf) {
    const token = await this.#transport.write(req);
    const outcome = await this.actions.record(token, csrf, parseFinanceId(topupId), parseRecordBody(body), key, { requestId: req.requestId ?? randomUUID() });
    res.status(outcome.status);
    return { data: outcome.payload };
  }
}
