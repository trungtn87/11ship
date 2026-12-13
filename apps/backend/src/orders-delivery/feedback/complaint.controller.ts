import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, AuthPrincipal } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { rejectBodyAndQuery } from '../../accounts/customer-profile/customer-profile-validation';
import { ComplaintService } from './complaint-service';
import { PartyRole } from './feedback-constants';
import { parseAttachmentUpload, parseComplaintListQuery, parseCreateComplaintBody, parseReconsiderBody, parseSupplementBody, parseUuid } from './feedback-validation';

type Key = string | string[] | undefined;
type Headers_ = { setHeader(name: string, value: string): unknown; status(code: number): unknown };

const requestIdOf = (request: { requestId?: string }): string => request.requestId ?? randomUUID();

function principalOf(request: AuthenticatedRequest): AuthPrincipal {
  if (request.auth === undefined) {
    throw new AppError('SESSION_INVALID');
  }
  return request.auth;
}

function roleOf(request: AuthenticatedRequest): PartyRole {
  const url = request.originalUrl ?? '';
  if (/\/customers\/me\/complaints(\/|\?|$)/.test(url)) {
    return 'CUSTOMER';
  }
  if (/\/shop\/me\/complaints(\/|\?|$)/.test(url)) {
    return 'SHOP';
  }
  if (/\/driver\/complaints(\/|\?|$)/.test(url)) {
    return 'SHIPPER';
  }
  throw new AppError('COMPLAINT_FORBIDDEN');
}

const FAMILIES = ['customers/me/complaints', 'shop/me/complaints', 'driver/complaints'];
const paths = (suffix: string): string[] => FAMILIES.map((family) => (suffix === '' ? family : `${family}/${suffix}`));

@UseGuards(SessionAuthGuard)
@Controller()
export class ComplaintController {
  constructor(private readonly complaints: ComplaintService) {}

  @Post(paths('attachments'))
  @HttpCode(201)
  async upload(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.complaints.upload(principalOf(request), roleOf(request), parseAttachmentUpload(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Get(paths('attachments/:attachment_id'))
  async picture(@Param('attachment_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown, @Res({ passthrough: true }) response: Headers_) {
    rejectBodyAndQuery(request, query);
    const picture = await this.complaints.readAttachment(principalOf(request), roleOf(request), parseUuid(id));
    response.setHeader('Content-Type', picture.contentType);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(picture.data);
  }

  @Post(paths(''))
  async create(@Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Headers_) {
    const outcome = await this.complaints.create(principalOf(request), roleOf(request), parseCreateComplaintBody(body), key, requestIdOf(request));
    response.status(outcome.status);
    return { data: outcome.payload };
  }

  @Get(paths(''))
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return { data: await this.complaints.list(principalOf(request), roleOf(request), parseComplaintListQuery(query)) };
  }

  @Get(paths(':complaint_id'))
  async read(@Param('complaint_id') id: string, @Req() request: AuthenticatedRequest, @Query() query: unknown) {
    rejectBodyAndQuery(request, query);
    return { data: await this.complaints.read(principalOf(request), roleOf(request), parseUuid(id)) };
  }

  @Post(paths(':complaint_id/supplement'))
  @HttpCode(200)
  async supplement(@Param('complaint_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.complaints.supplement(principalOf(request), roleOf(request), parseUuid(id), parseSupplementBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }

  @Post(paths(':complaint_id/reconsideration'))
  @HttpCode(200)
  async reconsider(@Param('complaint_id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: Key, @Req() request: AuthenticatedRequest) {
    const outcome = await this.complaints.requestReconsideration(principalOf(request), roleOf(request), parseUuid(id), parseReconsiderBody(body), key, requestIdOf(request));
    return { data: outcome.payload };
  }
}
