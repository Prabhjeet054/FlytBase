import {
  FRESHNESS_THRESHOLDS,
  type FreshnessKind,
  type FreshnessThresholdConfig,
} from './thresholds.js';

export type FreshnessState = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

export type FreshnessReason =
  | 'Live'
  | 'Aged beyond live threshold'
  | 'Delayed in transit'
  | 'Aged beyond delayed threshold'
  | 'You are offline'
  | 'Source offline'
  | 'Source removed'
  | 'Not reported';

export interface ComputeFreshnessInput {
  kind: FreshnessKind;
  capturedAt?: number | null;
  receivedAt?: number | null;
  now: number;
  sourceConnected?: boolean;
  viewerConnected?: boolean;
  exists?: boolean;
  removed?: boolean;
}

export interface FreshnessResult {
  state: FreshnessState;
  ageMs: number | null;
  reason: FreshnessReason;
  label: string;
}

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function formatVerboseAge(ms: number): string {
  const age = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (age < MINUTE_MS) {
    return `${Math.floor(age / SECOND_MS)}s`;
  }
  if (age < HOUR_MS) {
    return `${Math.floor(age / MINUTE_MS)} min`;
  }
  if (age < DAY_MS) {
    return `${Math.floor(age / HOUR_MS)}h`;
  }
  return `${Math.floor(age / DAY_MS)}d`;
}

function formatDelayDuration(ms: number): string {
  const age = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (age < MINUTE_MS) {
    return `${Math.max(1, Math.floor(age / SECOND_MS))}s`;
  }
  return formatVerboseAge(age);
}

/**
 * Pure, deterministic freshness classifier backed solely by FRESHNESS_THRESHOLDS.
 */
export function computeFreshness(input: ComputeFreshnessInput): FreshnessResult {
  const {
    kind,
    capturedAt,
    receivedAt,
    now,
    sourceConnected = true,
    viewerConnected = true,
    exists = true,
    removed = false,
  } = input;

  if (
    !exists ||
    removed ||
    capturedAt === undefined ||
    capturedAt === null ||
    !Number.isFinite(capturedAt)
  ) {
    if (removed) {
      return {
        state: 'unavailable',
        ageMs: null,
        reason: 'Source removed',
        label: 'Unavailable — removed',
      };
    }
    return {
      state: 'unavailable',
      ageMs: null,
      reason: 'Not reported',
      label: 'Unavailable — not reported',
    };
  }

  const ageMs = Number.isFinite(now) ? Math.max(0, now - capturedAt) : 0;

  if (!viewerConnected) {
    return {
      state: 'disconnected',
      ageMs,
      reason: 'You are offline',
      label: 'Disconnected — you are offline',
    };
  }

  if (!sourceConnected) {
    return {
      state: 'disconnected',
      ageMs,
      reason: 'Source offline',
      label: 'Disconnected — source offline',
    };
  }

  const threshold: FreshnessThresholdConfig =
    FRESHNESS_THRESHOLDS[kind] ?? FRESHNESS_THRESHOLDS.default;

  if (threshold.disconnectedMs !== undefined && ageMs > threshold.disconnectedMs) {
    return {
      state: 'disconnected',
      ageMs,
      reason: 'Source offline',
      label: 'Disconnected — source offline',
    };
  }

  if (ageMs > threshold.delayedMs) {
    return {
      state: 'stale',
      ageMs,
      reason: 'Aged beyond delayed threshold',
      label: `Stale — last seen ${formatVerboseAge(ageMs)} ago`,
    };
  }

  const transitLagMs =
    receivedAt !== undefined && receivedAt !== null && Number.isFinite(receivedAt)
      ? Math.max(0, receivedAt - capturedAt)
      : 0;
  const delayedInTransit = transitLagMs > threshold.liveMs;

  if (ageMs > threshold.liveMs || delayedInTransit) {
    const displayMs = Math.max(ageMs, transitLagMs);
    return {
      state: 'delayed',
      ageMs,
      reason:
        delayedInTransit && ageMs <= threshold.liveMs
          ? 'Delayed in transit'
          : 'Aged beyond live threshold',
      label: `Delayed ${formatDelayDuration(displayMs)}`,
    };
  }

  return {
    state: 'live',
    ageMs,
    reason: 'Live',
    label: 'Live',
  };
}
