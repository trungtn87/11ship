import { Controller, Get, Inject, Param, Query, Req } from '@nestjs/common';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { AdminRequest, AdminTransport } from '../admin-shippers/admin-shipper.controller';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { parseFinanceId, parseNoFinanceQuery } from '../../finance/finance-access/finance-access-validation';
import { AdminEinvoiceService } from './admin-einvoice-service';
import { parseAdminEinvoiceListQuery } from './admin-einvoice-validation';

@Controller('admin/finance/einvoices')
export class AdminEinvoiceController {
  readonly #transport: AdminTransport;

  constructor(
    private readonly invoices: AdminEinvoiceService,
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
}
