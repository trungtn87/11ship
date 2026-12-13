import { TechnicalError } from '../../platform/common/app-errors';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { BindingInfo } from '../client-device/client-device-binding-participant';
import { ClientIdentity } from './client-identity-reader';

export interface StoredResult {
  readonly accessToken: string;
  readonly expiresAt: string;
}

export interface IdentityCapture {
  identity: ClientIdentity | undefined;
  binding?: BindingInfo | undefined;
}

export function storedResultOf(payload: unknown): StoredResult {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new TechnicalError('internal', 'Invalid stored authentication result');
  }
  const { access_token: accessToken, expires_at: expiresAt } = payload as Record<string, unknown>;
  if (typeof accessToken !== 'string' || typeof expiresAt !== 'string') {
    throw new TechnicalError('internal', 'Invalid stored authentication result');
  }
  return { accessToken, expiresAt };
}

function identityBlockOf(identity: ClientIdentity): JsonObject {
  return {
    user_id: identity.user_id,
    phone_normalized: identity.phone_normalized,
    available_roles: identity.available_roles,
    active_role: identity.active_role,
    profile: { full_name: identity.profile.full_name, version: identity.profile.version },
    capabilities: { ...identity.capabilities },
    onboarding: { ...identity.onboarding },
    onboarding_required: identity.onboarding_required,
    role_selection_required: identity.role_selection_required,
    phone_verification_status: identity.phone_verification_status,
    ...(identity.account_status === undefined ? {} : { account_status: identity.account_status, limited_access: identity.limited_access ?? 'WALLET_ONLY', ...(identity.deletion_locked === true ? { deletion_locked: true } : {}) }),
  };
}

export function responseOf(identity: ClientIdentity, stored: StoredResult): JsonObject {
  return {
    ...identityBlockOf(identity),
    access_token: stored.accessToken,
    session: { expires_at: stored.expiresAt },
  };
}

export function sessionResponseOf(identity: ClientIdentity, expiresAtMs: number): JsonObject {
  return {
    ...identityBlockOf(identity),
    session: { expires_at: new Date(expiresAtMs).toISOString() },
  };
}

export function requireIdentity(capture: IdentityCapture): ClientIdentity {
  if (capture.identity === undefined) {
    throw new TechnicalError('internal', 'The authentication identity was not read');
  }
  return capture.identity;
}
