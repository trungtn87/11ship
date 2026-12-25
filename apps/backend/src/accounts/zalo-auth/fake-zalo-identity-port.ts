import { AppError } from '../../platform/common/app-errors';
import { normalizeVietnamMobile } from '../auth/phone';
import { ZaloIdentity, ZaloIdentityPort } from './zalo-identity-port';

const FAKE_ZALO_ID = /^fake:([A-Za-z0-9_-]{1,64})$/;
const FAKE_PHONE = /^fake:([0-9+]{9,16})$/;

export class FakeZaloIdentityPort implements ZaloIdentityPort {
  resolve(input: { accessToken: string; phoneToken: string }): Promise<ZaloIdentity> {
    const id = FAKE_ZALO_ID.exec(input.accessToken)?.[1];
    const rawPhone = FAKE_PHONE.exec(input.phoneToken)?.[1];
    const phoneNormalized = rawPhone === undefined ? undefined : normalizeVietnamMobile(rawPhone);
    if (id === undefined || phoneNormalized === undefined) {
      return Promise.reject(new AppError('ZALO_TOKEN_INVALID'));
    }
    return Promise.resolve({ zaloId: id, phoneNormalized });
  }
}
