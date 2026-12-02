import type { ConnectionQuality } from '../realtime/quality';

/** How often a phone sends a frame, by how its link is doing. */
export type LiveTier = 'good' | 'poor' | 'bad';

export const LIVE_TIER_INTERVAL_MS: Record<LiveTier, number> = {
  good: 250, // 4 fps
  poor: 1_000, // 1 fps
  bad: 4_000, // a still every 4 s
};

/** 480p long edge, JPEG q 0.5. */
export const LIVE_FRAME = { height: 480, quality: 0.5 } as const;
export const LIVE_MAX_MS = 10 * 60 * 1_000;
export const LIVE_BATTERY_WARN = 20;
export const LIVE_BATTERY_STOP = 15;

/**
 * Pick a tier from the connection quality and the recent frame ack times:
 * the slowest of the two wins, so a phone never queues frames it cannot send.
 */
export function liveTier(quality: ConnectionQuality, recentAckMs: readonly number[]): LiveTier {
  if (quality === 'bad' || quality === 'offline') return 'bad';
  const recent = recentAckMs.slice(-4);
  const worst = recent.length ? Math.max(...recent) : 0;
  if (worst > 2_500) return 'bad';
  if (quality === 'poor' || worst > 600) return 'poor';
  return 'good';
}

/** Frames per second from arrival times within the last few seconds. */
export function measuredFps(arrivals: readonly number[], now: number, windowMs = 5_000): number {
  const recent = arrivals.filter((at) => at > now - windowMs && at <= now);
  if (recent.length < 2) return recent.length / (windowMs / 1_000);
  const span = Math.max(1, now - recent[0]!);
  return Math.round(((recent.length - 1) / span) * 10_000) / 10;
}
