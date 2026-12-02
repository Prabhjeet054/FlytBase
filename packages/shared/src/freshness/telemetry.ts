import type { DroneState, DroneTelemetryField } from '../state/types.js';
import { computeFreshness, type FreshnessResult } from './computeFreshness.js';

export interface TelemetryFreshnessOptions {
  now: number;
  sourceConnected?: boolean;
  viewerConnected?: boolean;
  exists?: boolean;
  removed?: boolean;
}

export interface DroneFreshnessSummary {
  position: FreshnessResult;
  video: FreshnessResult;
  telemetryFields: Record<string, FreshnessResult>;
}

/**
 * Evaluate freshness for a single drone telemetry field using its own capturedAt/receivedAt.
 */
export function computeTelemetryFieldFreshness(
  field: Pick<DroneTelemetryField, 'capturedAt' | 'receivedAt'> | null | undefined,
  options: TelemetryFreshnessOptions,
): FreshnessResult {
  return computeFreshness({
    kind: 'droneTelemetry',
    capturedAt: field?.capturedAt,
    receivedAt: field?.receivedAt,
    now: options.now,
    sourceConnected: options.sourceConnected,
    viewerConnected: options.viewerConnected,
    exists: (options.exists ?? true) && field !== undefined && field !== null,
    removed: options.removed,
  });
}

/**
 * Evaluate independent freshness for each telemetry field on a drone (FR-3.2).
 */
export function computeDroneTelemetryFreshness(
  telemetry: Record<string, Pick<DroneTelemetryField, 'capturedAt' | 'receivedAt'>>,
  options: TelemetryFreshnessOptions,
): Record<string, FreshnessResult> {
  const result: Record<string, FreshnessResult> = {};
  for (const [fieldKey, field] of Object.entries(telemetry)) {
    result[fieldKey] = computeTelemetryFieldFreshness(field, options);
  }
  return result;
}

/**
 * Evaluate independent freshness for a drone's position, video stream, and each telemetry field.
 */
export function computeDroneFreshness(
  drone: DroneState | null | undefined,
  options: Pick<TelemetryFreshnessOptions, 'now' | 'viewerConnected'>,
): DroneFreshnessSummary {
  const exists = drone !== undefined && drone !== null;
  const removed = exists && !drone.attached;
  const sourceConnected = exists
    ? drone.attached && drone.status !== 'disconnected' && drone.status !== 'offline'
    : false;

  const position = computeFreshness({
    kind: 'dronePosition',
    capturedAt: drone?.position?.capturedAt,
    receivedAt: drone?.position?.receivedAt,
    now: options.now,
    sourceConnected,
    viewerConnected: options.viewerConnected,
    exists,
    removed,
  });

  const videoHasReading =
    exists && drone.streamState !== 'unavailable' && drone.streamStateUpdatedAt !== undefined;

  const video = computeFreshness({
    kind: 'droneVideo',
    capturedAt: videoHasReading ? drone.streamStateUpdatedAt : undefined,
    receivedAt: videoHasReading ? drone.streamStateUpdatedAt : undefined,
    now: options.now,
    sourceConnected: exists && drone.attached && drone.streamState !== 'disconnected',
    viewerConnected: options.viewerConnected,
    exists: videoHasReading,
    removed,
  });

  const telemetryFields = computeDroneTelemetryFreshness(drone?.telemetry ?? {}, {
    now: options.now,
    sourceConnected,
    viewerConnected: options.viewerConnected,
    exists,
    removed,
  });

  return {
    position,
    video,
    telemetryFields,
  };
}
