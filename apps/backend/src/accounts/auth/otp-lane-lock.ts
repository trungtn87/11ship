import { deriveLockKey, LockKey } from '../../platform/shared/lock-key';
import { OTP_IP_LOCK_DOMAIN, OTP_REQUEST_LOCK_DOMAIN } from './auth-constants';

export function otpRequestLockKey(phoneNormalized: string, purpose: string): LockKey {
  return deriveLockKey(OTP_REQUEST_LOCK_DOMAIN, [phoneNormalized, purpose]);
}

export function otpPhoneLockKey(phoneNormalized: string): LockKey {
  return deriveLockKey(OTP_REQUEST_LOCK_DOMAIN, ['phone', phoneNormalized]);
}

export function otpIpLockKey(ipHmac: string): LockKey {
  return deriveLockKey(OTP_IP_LOCK_DOMAIN, [ipHmac]);
}
