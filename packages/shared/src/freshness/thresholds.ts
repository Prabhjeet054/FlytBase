export interface FreshnessThresholdConfig {
  readonly liveMs: number;
  readonly delayedMs: number;
  readonly disconnectedMs?: number;
}

/**
 * Exact freshness thresholds from docs/ARCHITECTURE.md.
 * Defined once as const here and used nowhere else.
 */
export const FRESHNESS_THRESHOLDS = {
  droneTelemetry: { liveMs: 2_000, delayedMs: 5_000 },
  dronePosition: { liveMs: 2_000, delayedMs: 5_000 },
  droneVideo: { liveMs: 1_500, delayedMs: 4_000 },
  participantPosition: { liveMs: 10_000, delayedMs: 30_000 },
  participantPresence: { liveMs: 10_000, delayedMs: 20_000, disconnectedMs: 45_000 },
  default: { liveMs: 10_000, delayedMs: 30_000 },
} as const satisfies Record<string, FreshnessThresholdConfig>;

export type FreshnessKind = keyof typeof FRESHNESS_THRESHOLDS;
