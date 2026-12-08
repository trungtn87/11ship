import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { digestToken, parseCanonicalToken } from '../../accounts/auth/tokens';
import { AppError } from '../../platform/common/app-errors';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { SmsGatewayRepository } from './sms-gateway-repository';

export interface GatewayRequest {
  headers: Record<string, string | string[] | undefined>;
  gatewayDeviceId?: string;
}

@Injectable()
export class SmsGatewayAuthGuard implements CanActivate {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly repository: SmsGatewayRepository,
  ) {}

  async canActivate(executionContext: ExecutionContext): Promise<boolean> {
    const request = executionContext.switchToHttp().getRequest<GatewayRequest>();
    const header = request.headers.authorization;
    const value = typeof header === 'string' ? header : undefined;
    const match = value === undefined ? null : /^Bearer ([A-Za-z0-9_-]{43})$/.exec(value);
    const token = match === null ? undefined : parseCanonicalToken(match[1]);
    if (token === undefined) {
      throw new AppError('GATEWAY_UNAUTHORIZED');
    }
    const digest = digestToken(token);
    const deviceId = await this.transactions.withTransaction((context) => this.repository.findActiveDeviceByDigest(context, digest));
    if (deviceId === undefined) {
      throw new AppError('GATEWAY_UNAUTHORIZED');
    }
    request.gatewayDeviceId = deviceId;
    return true;
  }
}
