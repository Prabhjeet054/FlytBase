import type { DroneStreamStateValue } from '@lir/shared';

/** A frame younger than this is live. Between this and the frozen threshold it is delayed. */
export const VIDEO_LIVE_MAX_AGE_MS = 1_500;
/** Telemetry is still arriving, but no new frame has come in for this long. */
export const VIDEO_FROZEN_AFTER_MS = 4_000;

export interface StreamHealth {
  lastFrameAt: number | null;
  stopped: boolean;
  stateByIncident: Map<string, DroneStreamStateValue>;
}

export function ensureStream(
  drone: { streamHealth: Map<string, StreamHealth> },
  streamId: string,
): StreamHealth {
  const existing = drone.streamHealth.get(streamId);
  if (existing) return existing;
  const created: StreamHealth = { lastFrameAt: null, stopped: false, stateByIncident: new Map() };
  drone.streamHealth.set(streamId, created);
  return created;
}

export function nextStreamState(input: {
  now: number;
  lastFrameAt: number | null;
  lastTelemetryAt: number;
  telemetryFreshMs: number;
  stopped: boolean;
  linkLost: boolean;
}): DroneStreamStateValue | null {
  if (input.linkLost) return 'disconnected';
  if (input.stopped) return 'stopped';
  if (input.lastFrameAt === null) return null;
  const age = input.now - input.lastFrameAt;
  if (age <= VIDEO_LIVE_MAX_AGE_MS) return 'live';
  if (age <= VIDEO_FROZEN_AFTER_MS) return 'delayed';
  const telemetryFresh = input.now - input.lastTelemetryAt <= input.telemetryFreshMs;
  return telemetryFresh ? 'frozen' : 'delayed';
}
