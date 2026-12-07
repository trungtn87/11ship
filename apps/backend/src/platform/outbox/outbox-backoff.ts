export function backoffDelayMs(attemptCount: number, baseMs: number, capMs: number): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount < 1) {
    throw new RangeError('attemptCount must be a positive integer');
  }
  if (!Number.isSafeInteger(baseMs) || baseMs < 1 || !Number.isSafeInteger(capMs) || capMs < 1) {
    throw new RangeError('backoff base and cap must be positive integers');
  }
  const exponent = Math.min(attemptCount - 1, 40);
  return Math.min(capMs, baseMs * 2 ** exponent);
}
