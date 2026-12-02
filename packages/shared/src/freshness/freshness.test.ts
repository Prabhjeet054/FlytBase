import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DroneState } from '../state/types.js';
import {
  FRESHNESS_THRESHOLDS,
  computeDroneFreshness,
  computeDroneTelemetryFreshness,
  computeFreshness,
  computeTelemetryFieldFreshness,
  type FreshnessKind,
} from './index.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  'test-results',
  'playwright-report',
  '.git',
  'data',
]);
const CODE_FILE_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const HARDCODED_THRESHOLD_RE =
  /(?:\b(?:stale|delayed|live|liveMs|delayedMs)\b[^\n]{0,40}(?<!timeout:\s*)\b(?:1_?500|2_?000|4_?000|5_?000|10_?000|30_?000)\b|(?<!timeout:\s*)\b(?:1_?500|2_?000|4_?000|5_?000|10_?000|30_?000)\b[^\n]{0,40}\b(?:stale|delayed|live|liveMs|delayedMs)\b)/i;

function collectCodeFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectCodeFiles(fullPath));
    } else if (entry.isFile() && CODE_FILE_RE.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('FRESHNESS_THRESHOLDS', () => {
  it('matches docs/ARCHITECTURE.md exactly for every kind', () => {
    const s = 1_000;
    expect(FRESHNESS_THRESHOLDS).toEqual({
      droneTelemetry: { liveMs: 2 * s, delayedMs: 5 * s },
      dronePosition: { liveMs: 2 * s, delayedMs: 5 * s },
      droneVideo: { liveMs: 1.5 * s, delayedMs: 4 * s },
      participantPosition: { liveMs: 10 * s, delayedMs: 30 * s },
      participantPresence: { liveMs: 10 * s, delayedMs: 20 * s, disconnectedMs: 45 * s },
      default: { liveMs: 10 * s, delayedMs: 30 * s },
    });
  });

  it('keeps threshold literals exclusively in packages/shared/src/freshness/thresholds.ts', () => {
    const allowedRelPath = 'packages/shared/src/freshness/thresholds.ts';
    const scanRoots = ['packages', 'apps', 'e2e'].map((dir) => resolve(REPO_ROOT, dir));
    const violations: string[] = [];

    for (const root of scanRoots) {
      for (const filePath of collectCodeFiles(root)) {
        const relPath = relative(REPO_ROOT, filePath).replaceAll('\\', '/');
        if (relPath === allowedRelPath) continue;
        const lines = readFileSync(filePath, 'utf8').split('\n');
        lines.forEach((line, index) => {
          if (HARDCODED_THRESHOLD_RE.test(line)) {
            violations.push(`${relPath}:${index + 1}: ${line.trim()}`);
          }
        });
      }
    }

    expect(violations).toEqual([]);
  });
});

describe('computeFreshness', () => {
  const baseNow = 1_700_000_000_000;

  const boundaryCases = (
    Object.entries(FRESHNESS_THRESHOLDS) as Array<
      [FreshnessKind, (typeof FRESHNESS_THRESHOLDS)[FreshnessKind]]
    >
  ).flatMap(([kind, thresholds]) => {
    const cases: Array<{
      kind: FreshnessKind;
      caseName: string;
      ageMs: number;
      expectedState: 'live' | 'delayed' | 'stale' | 'disconnected';
    }> = [
      { kind, caseName: 'live', ageMs: thresholds.liveMs, expectedState: 'live' },
      { kind, caseName: 'live+1ms', ageMs: thresholds.liveMs + 1, expectedState: 'delayed' },
      { kind, caseName: 'delayed', ageMs: thresholds.delayedMs, expectedState: 'delayed' },
      { kind, caseName: 'delayed+1ms', ageMs: thresholds.delayedMs + 1, expectedState: 'stale' },
    ];
    if ('disconnectedMs' in thresholds && thresholds.disconnectedMs !== undefined) {
      cases.push(
        {
          kind,
          caseName: 'disconnected',
          ageMs: thresholds.disconnectedMs,
          expectedState: 'stale',
        },
        {
          kind,
          caseName: 'disconnected+1ms',
          ageMs: thresholds.disconnectedMs + 1,
          expectedState: 'disconnected',
        },
      );
    }
    return cases;
  });

  it.each(boundaryCases)(
    '$kind at $caseName ($ageMs ms) -> $expectedState',
    ({ kind, ageMs, expectedState }) => {
      const result = computeFreshness({
        kind,
        capturedAt: baseNow - ageMs,
        receivedAt: baseNow - ageMs,
        now: baseNow,
        sourceConnected: true,
        viewerConnected: true,
        exists: true,
      });

      expect(result.state).toBe(expectedState);
      expect(result.ageMs).toBe(ageMs);
    },
  );

  it.each([0, 500, 3_000, 15_000, 60_000, 300_000])(
    'viewerConnected=false always returns disconnected regardless of age (%i ms)',
    (ageMs) => {
      for (const sourceConnected of [true, false]) {
        const result = computeFreshness({
          kind: 'droneTelemetry',
          capturedAt: baseNow - ageMs,
          receivedAt: baseNow - ageMs,
          now: baseNow,
          sourceConnected,
          viewerConnected: false,
          exists: true,
        });

        expect(result.state).toBe('disconnected');
        expect(result.label).toBe('Disconnected — you are offline');
      }
    },
  );

  it('sourceConnected=false returns disconnected with reason mentioning "source"', () => {
    const result = computeFreshness({
      kind: 'dronePosition',
      capturedAt: baseNow - 500,
      now: baseNow,
      sourceConnected: false,
      viewerConnected: true,
      exists: true,
    });

    expect(result).toEqual({
      state: 'disconnected',
      ageMs: 500,
      reason: 'Source offline',
      label: 'Disconnected — source offline',
    });
    expect(result.reason.toLowerCase()).toContain('source');
  });

  it('returns unavailable when exists=false, source was removed, or capturedAt is undefined', () => {
    expect(
      computeFreshness({
        kind: 'droneTelemetry',
        capturedAt: baseNow,
        now: baseNow,
        sourceConnected: true,
        viewerConnected: true,
        exists: false,
      }),
    ).toEqual({
      state: 'unavailable',
      ageMs: null,
      reason: 'Not reported',
      label: 'Unavailable — not reported',
    });

    expect(
      computeFreshness({
        kind: 'participantPosition',
        capturedAt: undefined,
        now: baseNow,
        sourceConnected: true,
        viewerConnected: true,
        exists: true,
      }),
    ).toEqual({
      state: 'unavailable',
      ageMs: null,
      reason: 'Not reported',
      label: 'Unavailable — not reported',
    });

    expect(
      computeFreshness({
        kind: 'dronePosition',
        capturedAt: baseNow,
        now: baseNow,
        sourceConnected: false,
        viewerConnected: false,
        exists: true,
        removed: true,
      }),
    ).toEqual({
      state: 'unavailable',
      ageMs: null,
      reason: 'Source removed',
      label: 'Unavailable — removed',
    });
  });

  it('marks droneTelemetry delayed when receivedAt - capturedAt = 3s right at arrival', () => {
    const capturedAt = baseNow - 3_000;
    const receivedAt = baseNow;

    const rightAtArrival = computeFreshness({
      kind: 'droneTelemetry',
      capturedAt,
      receivedAt,
      now: receivedAt,
      sourceConnected: true,
      viewerConnected: true,
      exists: true,
    });

    expect(rightAtArrival.state).toBe('delayed');
    expect(rightAtArrival.label).toBe('Delayed 3s');

    // Even if viewer's synced now is slightly behind receivedAt, transit lag keeps it >= delayed
    const withZeroApparentAge = computeFreshness({
      kind: 'droneTelemetry',
      capturedAt,
      receivedAt,
      now: capturedAt,
      sourceConnected: true,
      viewerConnected: true,
      exists: true,
    });
    expect(withZeroApparentAge.state).toBe('delayed');
    expect(withZeroApparentAge.reason).toBe('Delayed in transit');
  });

  it('formats multi-minute stale labels cleanly', () => {
    expect(
      computeFreshness({
        kind: 'droneTelemetry',
        capturedAt: baseNow - 120_000,
        receivedAt: baseNow - 120_000,
        now: baseNow,
        sourceConnected: true,
        viewerConnected: true,
        exists: true,
      }),
    ).toEqual({
      state: 'stale',
      ageMs: 120_000,
      reason: 'Aged beyond delayed threshold',
      label: 'Stale — last seen 2 min ago',
    });
  });
});

describe('per-field drone telemetry freshness (FR-3.2)', () => {
  it('computes independent freshness per telemetry field while position keeps updating', () => {
    const now = 1_700_000_100_000;
    const drone: DroneState = {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Eagle 1',
      model: 'M350 RTK',
      source: 'sim',
      capabilities: ['thermal'],
      status: 'active',
      lastTelemetryAt: now - 500,
      attached: true,
      position: {
        lat: 37.4,
        lng: -121.9,
        capturedAt: now - 500,
        receivedAt: now - 450,
      },
      streamState: 'live',
      streamStateUpdatedAt: now - 2_000,
      warnings: [],
      telemetry: {
        altitudeM: {
          value: 45,
          unit: 'm',
          capturedAt: now - 500,
          receivedAt: now - 450,
        },
        windMps: {
          value: 6.2,
          unit: 'm/s',
          capturedAt: now - 3_500,
          receivedAt: now - 3_400,
        },
        battery: {
          value: 42,
          unit: '%',
          capturedAt: now - 8_000,
          receivedAt: now - 7_900,
        },
      },
    };

    const summary = computeDroneFreshness(drone, { now, viewerConnected: true });
    expect(summary.position.state).toBe('live');
    expect(summary.video.state).toBe('delayed');
    expect(summary.telemetryFields.altitudeM?.state).toBe('live');
    expect(summary.telemetryFields.windMps?.state).toBe('delayed');
    expect(summary.telemetryFields.battery).toEqual({
      state: 'stale',
      ageMs: 8_000,
      reason: 'Aged beyond delayed threshold',
      label: 'Stale — last seen 8s ago',
    });

    const missingBattery = computeTelemetryFieldFreshness(undefined, { now });
    expect(missingBattery.state).toBe('unavailable');

    const detachedTelemetry = computeDroneTelemetryFreshness(drone.telemetry, {
      now,
      removed: true,
      exists: false,
    });
    expect(detachedTelemetry.battery?.state).toBe('unavailable');
  });
});
