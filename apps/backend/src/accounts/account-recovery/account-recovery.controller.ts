import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { parseVerificationId } from '../auth/auth-validation';
import { AuthenticatedRequest } from '../auth/auth-principal';
import { OtpClientIp, OtpIpRequest } from '../auth/otp-client-ip';
import { AccountRecoveryService } from './account-recovery-service';
import {
  assertNoInput,
  parseResetOtpBody,
  parseResetOtpRequestBody,
  parseResetOtpVerifyBody,
  parseResetTestBody,
} from './account-recovery-validation';

@Controller('account-recovery')
export class AccountRecoveryController {
  constructor(
    private readonly recovery: AccountRecoveryService,
    private readonly clientIp: OtpClientIp,
  ) {}

  @Get('config')
  async config(@Query() query: unknown, @Body() body: unknown) {
    assertNoInput(query, body);
    return { data: { mode: await this.recovery.effectiveAppMode() } };
  }

  @Post('reset-test')
  @HttpCode(200)
  async resetTest(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    this.recovery.assertOpen();
    const outcome = await this.recovery.resetTest('APP_USER', parseResetTestBody(body), idempotencyKey, request.requestId ?? randomUUID());
    return { data: outcome.payload };
  }

  @Post('otp')
  @HttpCode(200)
  async requestOtp(@Body() body: unknown, @Req() request: OtpIpRequest) {
    this.recovery.assertSmsOtpOpen();
    await this.recovery.assertAppResetEnabled();
    const phone = parseResetOtpRequestBody(body).phoneNormalized;
    return { data: await this.recovery.requestOtp('APP_USER', phone, this.clientIp.identity(request)) };
  }

  @Post('otp/:verificationId/verify')
  @HttpCode(200)
  async verifyOtp(@Param('verificationId') verificationId: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    this.recovery.assertSmsOtpOpen();
    await this.recovery.assertAppResetEnabled();
    const id = parseVerificationId(verificationId);
    const input = parseResetOtpVerifyBody(body);
    return { data: await this.recovery.verifyOtp('APP_USER', id, input.otp, request.requestId ?? randomUUID()) };
  }

  @Post('reset')
  @HttpCode(200)
  async reset(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    this.recovery.assertSmsOtpOpen();
    await this.recovery.assertAppResetEnabled();
    const outcome = await this.recovery.resetWithProof('APP_USER', parseResetOtpBody(body), idempotencyKey, request.requestId ?? randomUUID());
    return { data: outcome.payload };
  }

  @Get('locked/config')
  lockedConfig(@Query() query: unknown, @Body() body: unknown) {
    assertNoInput(query, body);
    return { data: { mode: this.recovery.mode === 'SMS_OTP' ? 'SMS_OTP' : 'UNAVAILABLE' } };
  }

  @Post('locked/otp')
  @HttpCode(200)
  async requestRecoveryOtp(@Body() body: unknown, @Req() request: OtpIpRequest) {
    this.recovery.assertSmsOtpOpen();
    const phone = parseResetOtpRequestBody(body).phoneNormalized;
    return { data: await this.recovery.requestRecoveryOtp(phone, this.clientIp.identity(request)) };
  }

  @Post('locked/otp/:verificationId/verify')
  @HttpCode(200)
  async verifyRecoveryOtp(@Param('verificationId') verificationId: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    this.recovery.assertSmsOtpOpen();
    const id = parseVerificationId(verificationId);
    const input = parseResetOtpVerifyBody(body);
    return { data: await this.recovery.verifyRecoveryOtp(id, input.otp, request.requestId ?? randomUUID()) };
  }

  @Post('locked/recover')
  @HttpCode(200)
  async recover(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    this.recovery.assertSmsOtpOpen();
    const outcome = await this.recovery.recover(parseResetOtpBody(body), idempotencyKey, request.requestId ?? randomUUID());
    return { data: outcome.payload };
  }
}

@Controller('admin-recovery')
export class AdminAccountRecoveryController {
  constructor(
    private readonly recovery: AccountRecoveryService,
    private readonly clientIp: OtpClientIp,
  ) {}

  @Get('config')
  config(@Query() query: unknown, @Body() body: unknown) {
    assertNoInput(query, body);
    return { data: { mode: this.recovery.mode } };
  }

  @Post('reset-test')
  @HttpCode(200)
  async resetTest(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    this.recovery.assertOpen();
    const outcome = await this.recovery.resetTest('ADMIN_WEB', parseResetTestBody(body), idempotencyKey, request.requestId ?? randomUUID());
    return { data: outcome.payload };
  }

  @Post('otp')
  @HttpCode(200)
  async requestOtp(@Body() body: unknown, @Req() request: OtpIpRequest) {
    this.recovery.assertSmsOtpOpen();
    const phone = parseResetOtpRequestBody(body).phoneNormalized;
    return { data: await this.recovery.requestOtp('ADMIN_WEB', phone, this.clientIp.identity(request)) };
  }

  @Post('otp/:verificationId/verify')
  @HttpCode(200)
  async verifyOtp(@Param('verificationId') verificationId: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    this.recovery.assertSmsOtpOpen();
    const id = parseVerificationId(verificationId);
    const input = parseResetOtpVerifyBody(body);
    return { data: await this.recovery.verifyOtp('ADMIN_WEB', id, input.otp, request.requestId ?? randomUUID()) };
  }

  @Post('reset')
  @HttpCode(200)
  async reset(
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    this.recovery.assertSmsOtpOpen();
    const outcome = await this.recovery.resetWithProof('ADMIN_WEB', parseResetOtpBody(body), idempotencyKey, request.requestId ?? randomUUID());
    return { data: outcome.payload };
  }
}
