import { haversineMeters } from '../geo.js';

/**
 * Adaptive participant position sharing (FR-2.2, NFR 8.3).
 *
 * A phone sends often while its owner walks, rarely while they stand still, and
 * rarely on a bad link. A big jump is always sent at once.
 */
export const POSITION_SHARING = {
  movingIntervalMs: 3_000,
  stillIntervalMs: 15_000,
  badNetworkIntervalMs: 30_000,
  /** Moving means more than this many metres from the last sent fix. */
  moveThresholdM: 2,
  /** A jump this large is sent immediately whatever the interval. */
  significantMoveM: 15,
  /** While offline only one queued point per window is kept, plus the latest. */
  offlineTrackIntervalMs: 20_000,
  /** Queued offline points may be this old when they finally reach the server. */
  maxQueuedAgeMs: 60 * 60_000,
} as const;

export type PositionSendReason =
  | 'first'
  | 'significant_move'
  | 'moving'
  | 'still'
  | 'bad_network'
  | 'wait';

export interface SentFix {
  lat: number;
  lng: number;
  sentAt: number;
}

export interface PositionSendInput {
  last: SentFix | null;
  fix: { lat: number; lng: number };
  now: number;
  networkBad: boolean;
}

export interface PositionSendDecision {
  send: boolean;
  reason: PositionSendReason;
  /** The interval that applies to the current motion and network state. */
  intervalMs: number;
  movedM: number;
}

/** Decide whether a fix should be sent now. Pure: the caller owns timers and clocks. */
export function decidePositionSend(input: PositionSendInput): PositionSendDecision {
  const { last, fix, now, networkBad } = input;
  if (!last) {
    return { send: true, reason: 'first', intervalMs: POSITION_SHARING.movingIntervalMs, movedM: 0 };
  }
  const movedM = haversineMeters(last, fix);
  const elapsed = now - last.sentAt;
  if (movedM > POSITION_SHARING.significantMoveM) {
    return {
      send: true,
      reason: 'significant_move',
      intervalMs: POSITION_SHARING.movingIntervalMs,
      movedM,
    };
  }
  if (networkBad) {
    const intervalMs = POSITION_SHARING.badNetworkIntervalMs;
    return { send: elapsed >= intervalMs, reason: elapsed >= intervalMs ? 'bad_network' : 'wait', intervalMs, movedM };
  }
  const moving = movedM > POSITION_SHARING.moveThresholdM;
  const intervalMs = moving ? POSITION_SHARING.movingIntervalMs : POSITION_SHARING.stillIntervalMs;
  if (elapsed >= intervalMs) {
    return { send: true, reason: moving ? 'moving' : 'still', intervalMs, movedM };
  }
  return { send: false, reason: 'wait', intervalMs, movedM };
}

export interface TimedPoint {
  capturedAt: number;
}

/**
 * Thin a queued offline track: keep the first point of every window plus the latest point.
 * Order is preserved (oldest first).
 */
export function thinQueuedTrack<T extends TimedPoint>(
  points: readonly T[],
  windowMs: number = POSITION_SHARING.offlineTrackIntervalMs,
): T[] {
  if (points.length <= 1) return [...points];
  const sorted = [...points].sort((left, right) => left.capturedAt - right.capturedAt);
  const latest = sorted[sorted.length - 1]!;
  const kept: T[] = [];
  let windowStart = Number.NEGATIVE_INFINITY;
  for (const point of sorted.slice(0, -1)) {
    if (point.capturedAt - windowStart >= windowMs) {
      kept.push(point);
      windowStart = point.capturedAt;
    }
  }
  kept.push(latest);
  return kept;
}

/** Heading in degrees from a DeviceOrientation reading, or undefined when unknown. */
export function headingFromOrientation(reading: {
  webkitCompassHeading?: number | null;
  alpha?: number | null;
  absolute?: boolean;
}): number | undefined {
  if (typeof reading.webkitCompassHeading === 'number' && Number.isFinite(reading.webkitCompassHeading)) {
    return normalizeDeg(reading.webkitCompassHeading);
  }
  if (reading.absolute && typeof reading.alpha === 'number' && Number.isFinite(reading.alpha)) {
    return normalizeDeg(360 - reading.alpha);
  }
  return undefined;
}

export function normalizeDeg(value: number): number {
  const wrapped = value % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}
