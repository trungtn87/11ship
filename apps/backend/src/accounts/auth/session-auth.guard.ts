import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_LOCKED_DRIVER } from './allow-locked-driver';
import { isNativeSession } from '../client-device/client-device-constants';
import { ClientDeviceProofService } from '../client-device/client-device-proof-service';
import { assertPlatformAllowed, CLIENT_AUTH_SETTINGS, ClientAuthSettings } from '../client-auth/client-auth-policy';
import { AppError } from '../../platform/common/app-errors';
import { AuthenticatedRequest } from './auth-principal';
import { SessionService, bearerTokenFrom } from './session-service';

/**
 * Authenticates the opaque Bearer token and attaches the database principal. New PASSWORD sessions require no device proof.
 * Existing native sessions keep their original device proof until password re-login; client labels cannot change that mode.
 * Business transactions recheck live session/account/role state under their locks.
 */
@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    // Optional so that a module without the native device binding (a unit test) keeps the plain Bearer guard.
    @Optional() private readonly deviceProof?: ClientDeviceProofService,
    @Optional() @Inject(CLIENT_AUTH_SETTINGS) private readonly nativeSettings?: ClientAuthSettings,
    // Reads the @AllowLockedDriver() mark of the route; without it (a unit harness) every locked account is refused.
    @Optional() private readonly reflector?: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const allowLockedDriver =
      this.reflector?.getAllAndOverride<boolean | undefined>(ALLOW_LOCKED_DRIVER, [context.getHandler(), context.getClass()]) === true;
    const principal = await this.sessions.authenticate(request.headers['authorization'], { allowLockedDriver });
    // The WEB policy is decided on every request, not only when the session is issued: a WEB session that was issued while
    // CLIENT_AUTH_WEB_ENABLED was on is refused as soon as the switch is off (LOCAL_WEB still serves it). Fail closed without settings.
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
      // The native gate is on: a session that is neither a proven native one nor a local web one (an ordinary session minted
      // earlier under another label, e.g. ANDROID/OTHER or IOS/FOOD) is not served. Fail closed, whatever its label says.
      throw new AppError('DEVICE_PROOF_REQUIRED');
    }
    request.auth = principal;
    return true;
  }
}
