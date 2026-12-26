import { AppError } from '../../platform/common/app-errors';

export const ZALO_IDENTITY_PORT = Symbol('ZALO_IDENTITY_PORT');

export interface ZaloIdentityPort {
  resolveId(input: { accessToken: string }): Promise<string>;
  resolvePhone(input: { accessToken: string; phoneToken: string }): Promise<string>;
}

export class UnconfiguredZaloIdentityPort implements ZaloIdentityPort {
  resolveId(): Promise<string> {
    return Promise.reject(new AppError('ZALO_NOT_CONFIGURED'));
  }

  resolvePhone(): Promise<string> {
    return Promise.reject(new AppError('ZALO_NOT_CONFIGURED'));
  }
}
