import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { parseNoAccessQuery } from '../admin-access/admin-access-validation';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { AdminLimiter } from '../admin-auth/admin-limiter';
import { AdminRequest, AdminTransport, Csrf, StatusResponse } from '../admin-shippers/admin-shipper.controller';
import { ComplianceReportService } from './report-service';
import { DocumentService } from './document-service';
import { documentRef } from './document-input';
import { ComplianceService } from './compliance-service';
import { CalendarService } from './calendar-service';
import { command, dateValue } from './calendar-task';
import { parseChange } from './compliance-validation';

@Controller('admin/compliance')
export class ComplianceController {
  private readonly transport: AdminTransport;

  constructor(private readonly reports: ComplianceReportService, private readonly files: DocumentService, private readonly service: ComplianceService, private readonly calendar: CalendarService, limiter: AdminLimiter, @Inject(ADMIN_AUTH_CONFIG) config: AdminAuthConfig) {
    this.transport = new AdminTransport(limiter, config);
  }

  @Get('reports')
  async report(@Req() request: AdminRequest, @Query() query: unknown) {
    const token = this.transport.read(request);
    return { data: await this.reports.read(token, request.requestId ?? randomUUID(), query) };
  }

  @Post('reports/export')
  @HttpCode(200)
  async export(@Req() request: AdminRequest, @Query() query: unknown, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf,
    @Res({ passthrough: true }) response: StatusResponse) {
    const token = await this.transport.write(request);
    parseNoAccessQuery(query);
    const result = await this.reports.export(token, csrf, key, request.requestId ?? randomUUID(), body);
    response.status(result.status);
    return { data: result.payload };
  }

  @Get('documents')
  async documents(@Req() request: AdminRequest, @Query() query: unknown) {
    const token = this.transport.read(request);
    parseNoAccessQuery(query);
    return { data: await this.files.read(token, request.requestId ?? randomUUID()) };
  }

  @Get('documents/:id/:version/:mode')
  async document(@Req() request: AdminRequest, @Query() query: unknown, @Param('id') id: string,
    @Param('version') version: string, @Param('mode') mode: string) {
    const token = this.transport.read(request);
    parseNoAccessQuery(query);
    if (!['history', 'download', 'preview'].includes(mode) || !/^[1-9][0-9]{0,9}$/.test(version)) throw new AppError('ADMIN_INPUT_INVALID');
    return { data: await this.files.read(token, request.requestId ?? randomUUID(), { ...documentRef(id, Number(version)), mode }) };
  }

  @Post('documents')
  @HttpCode(200)
  async submit(@Req() request: AdminRequest, @Query() query: unknown, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf,
    @Res({ passthrough: true }) response: StatusResponse) {
    const token = await this.transport.write(request);
    parseNoAccessQuery(query);
    const result = await this.files.save(token, csrf, key, request.requestId ?? randomUUID(), body);
    response.status(result.status);
    return { data: result.payload };
  }

  @Get('profile')
  async profile(@Req() request: AdminRequest, @Query() query: unknown) {
    const token = this.transport.read(request);
    parseNoAccessQuery(query);
    return { data: await this.service.read(token, request.requestId ?? randomUUID()) };
  }

  @Get('history/:version')
  async history(@Req() request: AdminRequest, @Query() query: unknown, @Param('version') version: string) {
    const token = this.transport.read(request);
    parseNoAccessQuery(query);
    if (!/^[1-9]\d{0,9}$/.test(version) || Number(version) > 2147483647) throw new AppError('ADMIN_INPUT_INVALID');
    return { data: await this.service.read(token, request.requestId ?? randomUUID(), Number(version)) };
  }

  @Post('profile')
  @HttpCode(200)
  async save(@Req() request: AdminRequest, @Query() query: unknown, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf,
    @Res({ passthrough: true }) response: StatusResponse) {
    const token = await this.transport.write(request);
    parseNoAccessQuery(query);
    const result = await this.service.save(token, csrf, key, request.requestId ?? randomUUID(), parseChange(body));
    response.status(result.status);
    return { data: result.payload };
  }

  @Get('calendar')
  async list(@Req() request: AdminRequest, @Query() query: Record<string, unknown>) {
    const token = this.transport.read(request);
    const { simulation, ...rest } = query;
    parseNoAccessQuery(rest);
    return { data: await this.calendar.read(token, request.requestId ?? randomUUID(), simulation === undefined ? undefined : dateValue(simulation)) };
  }

  @Get('reminders')
  async reminders(@Req() request: AdminRequest, @Query() query: unknown) {
    const token = this.transport.read(request);
    parseNoAccessQuery(query);
    return { data: await this.calendar.read(token, request.requestId ?? randomUUID(), undefined, true) };
  }

  @Post('calendar')
  @HttpCode(200)
  async update(@Req() request: AdminRequest, @Query() query: unknown, @Body() body: unknown,
    @Headers('x-csrf-token') csrf: Csrf, @Headers('idempotency-key') key: Csrf,
    @Res({ passthrough: true }) response: StatusResponse) {
    const token = await this.transport.write(request);
    parseNoAccessQuery(query);
    const result = await this.calendar.save(token, csrf, key, request.requestId ?? randomUUID(), command(body));
    response.status(result.status);
    return { data: result.payload };
  }
}
