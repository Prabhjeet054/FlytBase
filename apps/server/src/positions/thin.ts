import { haversineMeters } from '@lir/shared';

export const POSITION_EVENT_MIN_INTERVAL_MS = 5_000;
export const POSITION_EVENT_MIN_MOVE_M = 10;

export type PositionPoint = { lat: number; lng: number; receivedAt: number };

/** Emit a position.sampled event on the first sample, after 5s, or after a move over 10m. */
export function shouldAppendPositionEvent(
  previous: PositionPoint | undefined,
  next: PositionPoint,
): boolean {
  if (!previous) return true;
  if (next.receivedAt - previous.receivedAt >= POSITION_EVENT_MIN_INTERVAL_MS) return true;
  return haversineMeters(previous, next) > POSITION_EVENT_MIN_MOVE_M;
}
