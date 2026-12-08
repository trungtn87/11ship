export function isExpiredAt(expiresAtMs: number, nowMs: number): boolean {
  return expiresAtMs <= nowMs;
}
