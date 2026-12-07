import { ACTIVATION_COOKIE } from './admin-activation-constants';

export function activationCookie(token: string, maxAgeSeconds: number): string {
  return `${ACTIVATION_COOKIE}=${token}; Max-Age=${Math.max(1, Math.floor(maxAgeSeconds))}; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

export function clearedActivationCookie(): string {
  return `${ACTIVATION_COOKIE}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; Secure; HttpOnly; SameSite=Strict`;
}
