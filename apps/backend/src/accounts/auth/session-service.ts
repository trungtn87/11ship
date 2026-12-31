import { Inject, Injectable, Optional } from '@nestjs/common';
import { ZALO_ORDERING_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { AppError } from '../../platform/common/app-errors';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, standardAccountOriginPolicy } from './account-origin';
import { AuthPrincipal } from './auth-principal';
import { DailyActiveRecorder } from '../daily-active/daily-active-recorder';
import { SessionRepository } from './session-repository';
import { digestToken, parseCanonicalToken } from './tokens';

const BEARER = /^Bearer ([A-Za-z0-9_-]+)$/i;

export function bearerTokenFrom(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') {
    return undefined;
  }
  const match = BEARER.exec(header);
  if (match === null || match[1] === undefined) {
    return undefined;
  }
  return parseCanonicalToken(match[1]);
}

@Injectable()
export class SessionService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly sessions: SessionRepository,
    @Optional() @Inject(ACCOUNT_ORIGIN_POLICY) private readonly policy: AccountOriginPolicy = standardAccountOriginPolicy(),
    @Optional() private readonly settings?: SystemSettingsReader,
    @Optional() private readonly dailyActive?: DailyActiveRecorder,
  ) {}

  async authenticate(authorization: string | string[] | undefined, options: { readonly allowLockedDriver?: boolean; readonly allowZaloWhenOff?: boolean } = {}): Promise<AuthPrincipal> {
    const token = bearerTokenFrom(authorization);
    if (token === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    const digest = digestToken(token);
    const view = await this.transactions.withTransaction((context) =>
      this.sessions.findByDigest(context, digest),
    );
    if (view === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    if (!this.policy.allows({ accountOrigin: view.accountOrigin, phoneNormalized: view.phoneNormalized })) {
      throw new AppError('SESSION_INVALID');
    }
    if (view.revoked) {
      throw new AppError('SESSION_REVOKED');
    }
    if (view.expired) {
      throw new AppError('SESSION_EXPIRED');
    }
    if (view.userStatus !== 'ACTIVE' && !(options.allowLockedDriver === true && view.activeRole === 'DRIVER')) {
      throw new AppError('ACCOUNT_DISABLED');
    }
    if (view.authMethod === 'ZALO_MINIAPP' && options.allowZaloWhenOff !== true && (this.settings === undefined || !(await this.settings.isEnabled(ZALO_ORDERING_ENABLED)))) {
      throw new AppError('ZALO_ORDERING_DISABLED');
    }
    const principal: AuthPrincipal = {
      userId: view.userId,
      sessionId: view.sessionId,
      activeRole: view.activeRole,
      phoneNormalized: view.phoneNormalized,
      platform: view.platform,
      app: view.app,
      authMethod: view.authMethod,
    };
    this.dailyActive?.note(principal);
    return principal;
  }
}
