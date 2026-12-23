import { ClientPasswordService } from './client-password-service';
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthenticatedRequest, AuthPrincipal } from '../auth/auth-principal';
import { AllowLockedDriver } from '../auth/allow-locked-driver';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { AppError } from '../../platform/common/app-errors';
import { OtpClientIp, OtpIpRequest } from '../auth/otp-client-ip';
import { NativeRequestEvidence } from '../client-device/client-device-proof-service';
import { BindingInfo } from '../client-device/client-device-binding-participant';
import { CLIENT_AUTH_SETTINGS, ClientAuthSettings } from './client-auth-policy';
import {
  parseClientContextBody,
  parseClientPasswordBody,
  parseClientLoginBody,
  parseClientLogoutBody,
  parseClientRegisterBody,
  parseClientUnverifiedRegisterBody,
} from './client-auth-validation';
import { ClientLoginService } from './client-login-service';
import { ClientRegistrationService } from './client-registration-service';
import { ClientSessionService } from './client-session-service';

interface StatusSettableResponse {
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
}

function evidenceOf(request: AuthenticatedRequest): NativeRequestEvidence {
  return {
    method: request.method ?? 'GET',
    url: request.originalUrl ?? '',
    rawBody: request.rawBody ?? Buffer.alloc(0),
    headers: request.headers,
  };
}

function bindingHeaders(response: StatusSettableResponse, binding: BindingInfo | undefined): void {
  if (binding !== undefined) {
    response.setHeader('X-Device-Binding-Id', binding.bindingId);
    response.setHeader('X-Device-Binding-Generation', String(binding.generation));
  }
}

@Controller('client-auth')
export class ClientAuthController {
  constructor(
    private readonly passwords: ClientPasswordService,
    private readonly registration: ClientRegistrationService,
    private readonly login: ClientLoginService,
    private readonly sessions: ClientSessionService,
    @Inject(CLIENT_AUTH_SETTINGS) private readonly settings: ClientAuthSettings,
    private readonly clientIp: OtpClientIp,
  ) {}

  @Get('config')
  async config(@Query() query: unknown, @Body() body: unknown) {
    if (!isEmptyObject(query) || !(body === undefined || isEmptyObject(body))) {
      throw new BadRequestException();
    }
    return { data: { registration_verification: await this.registration.currentMode() } };
  }

  @Post('register')
  async register(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest & OtpIpRequest,
    @Res({ passthrough: true }) response: StatusSettableResponse,
  ) {
    const requestId = request.requestId ?? randomUUID();
    const mode = await this.registration.currentMode();
    const webWithProof = this.registration.requiresWebProof() && declaresWeb(body) && hasProofField(body);
    const outcome =
      mode === 'DISABLED_TEST'
        ? await this.registration.registerUnverifiedTest(parseClientUnverifiedRegisterBody(body), idempotencyKey, requestId, evidenceOf(request))
        : mode === 'NOT_REQUIRED' && !webWithProof
          ? await this.registration.registerUnverified(parseClientUnverifiedRegisterBody(body), idempotencyKey, requestId, evidenceOf(request), this.clientIp.identity(request))
          : await this.registration.register(parseClientRegisterBody(body), idempotencyKey, requestId, evidenceOf(request));
    response.status(outcome.status);
    bindingHeaders(response, 'binding' in outcome ? outcome.binding : undefined);
    return { data: outcome.payload };
  }

  @Post('login')
  @HttpCode(200)
  async loginUser(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest & OtpIpRequest,
    @Res({ passthrough: true }) response: StatusSettableResponse,
  ) {
    const input = parseClientLoginBody(body);
    const outcome = await this.login.login(input, idempotencyKey, request.requestId ?? randomUUID(), evidenceOf(request), this.clientIp.identity(request));
    bindingHeaders(response, outcome.binding);
    return { data: outcome.payload };
  }

  @Get('me')
  @AllowLockedDriver()
  @UseGuards(SessionAuthGuard)
  async me(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: StatusSettableResponse) {
    const outcome = await this.sessions.me(this.#principal(request));
    bindingHeaders(response, outcome.binding);
    return { data: outcome.payload };
  }

  @Post('change-password')
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  async changePassword(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.passwords.change(this.#principal(request), parseClientPasswordBody(body), idempotencyKey, request.requestId ?? randomUUID());
  }

  @Post('context')
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  async selectContext(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    const input = parseClientContextBody(body);
    const outcome = await this.sessions.selectContext(
      this.#principal(request),
      input,
      idempotencyKey,
      request.requestId ?? randomUUID(),
    );
    return { data: outcome.payload };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Body() body: unknown,
    @Headers('authorization') authorization: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    parseClientLogoutBody(body);
    await this.sessions.logout(authorization, request.requestId ?? randomUUID(), evidenceOf(request));
  }

  #principal(request: AuthenticatedRequest): AuthPrincipal {
    if (request.auth === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return request.auth;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function declaresWeb(body: unknown): boolean {
  return isPlainObject(body) && isPlainObject(body.device) && body.device.platform === 'WEB';
}

function hasProofField(body: unknown): boolean {
  return isPlainObject(body) && 'verification_token' in body;
}

function isEmptyObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
}
