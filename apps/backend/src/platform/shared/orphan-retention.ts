export const ORPHAN_MIN_RETENTION_SECONDS = 24 * 3600;
export const ORPHAN_REPLAY_MARGIN_SECONDS = 3600;

export function orphanRetentionSeconds(replayTtlSeconds: number, minimumSeconds: number = ORPHAN_MIN_RETENTION_SECONDS): number {
  return Math.max(minimumSeconds, replayTtlSeconds + ORPHAN_REPLAY_MARGIN_SECONDS);
}
