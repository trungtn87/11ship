import { AppError } from '../../platform/common/app-errors';

export const ZALO_IDENTITY_PORT = Symbol('ZALO_IDENTITY_PORT');

export interface ZaloIdentity {
  readonly zaloId: string;
  readonly phoneNormalized: string;
}

export interface ZaloIdentityPort {
  resolve(input: { accessToken: string; phoneToken: string }): Promise<ZaloIdentity>;
}

export class UnconfiguredZaloIdentityPort implements ZaloIdentityPort {
  resolve(): Promise<ZaloIdentity> {
    return Promise.reject(new AppError('ZALO_NOT_CONFIGURED'));
  }
}
