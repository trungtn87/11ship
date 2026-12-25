import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_LOCKED_DRIVER } from './allow-locked-driver';
import { ALLOW_ZALO_SESSION } from './allow-zalo-session';
import { ALLOW_ZALO_WHEN_OFF } from './allow-zalo-when-off';
import { isNativeSession } from '../client-device/client-device-constants';
import { ClientDeviceProofService } from '../client-device/client-device-proof-service';
import { assertPlatformAllowed, CLIENT_AUTH_SETTINGS, ClientAuthSettings } from '../client-auth/client-auth-policy';
import { AppError } from '../../platform/common/app-errors';
import { AuthenticatedRequest } from './auth-principal';
import { SessionService, bearerTokenFrom } from './session-service';

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    @Optional() private readonly deviceProof?: ClientDeviceProofService,
    @Optional() @Inject(CLIENT_AUTH_SETTINGS) private readonly nativeSettings?: ClientAuthSettings,
    @Optional() private readonly reflector?: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const allowLockedDriver =
      this.reflector?.getAllAndOverride<boolean | undefined>(ALLOW_LOCKED_DRIVER, [context.getHandler(), context.getClass()]) === true;
    const allowZaloWhenOff = this.reflector?.getAllAndOverride<boolean | undefined>(ALLOW_ZALO_WHEN_OFF, [context.getHandler()]) === true;
    const principal = await this.sessions.authenticate(request.headers['authorization'], { allowLockedDriver, allowZaloWhenOff });
    if (principal.platform === 'ZALO' || principal.authMethod === 'ZALO_MINIAPP') {
      if (principal.platform !== 'ZALO' || principal.authMethod !== 'ZALO_MINIAPP' || principal.app !== 'FOOD') {
        throw new AppError('SESSION_INVALID');
      }
      const zaloAllowed = this.reflector?.getAllAndOverride<boolean | undefined>(ALLOW_ZALO_SESSION, [context.getHandler()]) === true;
      if (!zaloAllowed) {
        throw new AppError('ZALO_SESSION_FORBIDDEN');
      }
      request.auth = principal;
      return true;
    }
    if (principal.platform === 'WEB') {
      if (this.nativeSettings === undefined) {
        throw new AppError('DEVICE_PROOF_REQUIRED');
      }
      assertPlatformAllowed(this.nativeSettings, 'WEB');
    }
    if (isNativeSession(principal.platform, principal.app) && principal.authMethod !== 'PASSWORD') {
      const token = bearerTokenFrom(request.headers['authorization']);
      if (this.deviceProof === undefined || token === undefined) {
        throw new AppError('SESSION_INVALID');
      }
      await this.deviceProof.verifyBearerRequest(
        {
          method: request.method ?? 'GET',
          url: request.originalUrl ?? '',
          rawBody: request.rawBody ?? Buffer.alloc(0),
          headers: request.headers,
        },
        token,
        { sessionId: principal.sessionId, platform: principal.platform, app: principal.app },
      );
    } else if (this.nativeSettings?.androidEnabled === true && principal.platform !== 'WEB' && principal.authMethod !== 'PASSWORD') {
      throw new AppError('DEVICE_PROOF_REQUIRED');
    }
    request.auth = principal;
    return true;
  }
}
