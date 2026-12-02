import { describe, expect, it } from 'vitest';
import type { DroneState, IncidentState } from '@lir/shared';
import {
  clampZoom,
  detectionLabel,
  directionsFromGate,
  lookingAtPlace,
  offeredStreams,
  snapshotCaption,
} from './liveViewModel';
import { leavingNotices } from './leavingNotice';
import type { SiteFeature } from '../api';

const droneA = 'd0000001-0000-4000-8000-000000000001';
const droneB = 'd0000002-0000-4000-8000-000000000002';
const now = Date.UTC(2026, 11, 2, 2, 31, 14);

const building: SiteFeature = {
  type: 'Feature',
  properties: { label: 'Building B', category: 'building' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-121.90055, 37.39972],
        [-121.90031, 37.39972],
        [-121.90031, 37.39993],
        [-121.90055, 37.39993],
        [-121.90055, 37.39972],
      ],
    ],
  },
};

function drone(id: string, patch: Partial<DroneState> = {}): DroneState {
  return {
    id,
    name: id,
    model: 'm30t',
    source: 'sim',
    capabilities: ['video.rgb', 'video.thermal'],
    status: 'flying',
    lastTelemetryAt: now,
    attached: true,
    telemetry: {},
    warnings: [],
    streamState: 'live',
    ...patch,
  };
}

describe('live view copy', () => {
  it('names a thermal detection on the roof of Building B', () => {
    expect(lookingAtPlace([building], 37.39982, -121.90043)).toBe('roof of Building B');
    expect(
      detectionLabel({
        label: 'person',
        streamId: 'thermal',
        confidence: 0.92,
        place: 'roof of Building B',
      }),
    ).toBe('Person (thermal, 92%) — roof of Building B');
  });

  it('captions a snapshot with the drone, stream, time, and place', () => {
    const caption = snapshotCaption({
      droneName: 'Drone 2',
      streamKind: 'thermal',
      capturedAt: now,
      place: 'roof of Building B',
    });
    expect(caption).toContain('Drone 2 thermal,');
    expect(caption).toContain('looking at roof of Building B');
    expect(caption).toMatch(/\d{2}:\d{2}:\d{2}/);
  });

  it('gives straight-line directions from the gate and the nearest access route', () => {
    const text = directionsFromGate(
      { lat: 37.39982, lng: -121.90043 },
      { lat: 37.39935, lng: -121.90082, label: 'Gate South' },
      [
        {
          id: '44444444-4444-4444-8444-444444444441',
          incidentId: '11111111-1111-4111-8111-111111111111',
          kind: 'line',
          category: 'access_route',
          label: 'West access',
          geometry: {
            type: 'LineString',
            coordinates: [
              [-121.9005, 37.3998],
              [-121.9004, 37.39985],
            ],
          },
          version: 1,
          status: 'active',
          createdBy: '22222222-2222-4222-8222-222222222221',
          createdAt: now,
        },
      ],
    );
    expect(text).toMatch(/m, bearing \d+° from Gate South/);
    expect(text).toContain('Nearest route: West access');
  });

  it('warns viewers and people inside the footprint, then says the drone has left', () => {
    const returning = drone(droneA, {
      position: { lat: 37.4, lng: -121.9, capturedAt: now, receivedAt: now },
      camera: {
        altM: 80,
        headingDeg: 0,
        gimbalPitchDeg: -90,
        gimbalYawDeg: 0,
        fovHDeg: 80,
        fovVDeg: 60,
        zoom: 1,
        streamKind: 'thermal',
        capturedAt: now,
        receivedAt: now,
      },
      warnings: [{ name: 'rth_started', occurredAt: now, recordedAt: now, seq: 4 }],
      telemetry: {
        rth_eta_sec: { value: 120, unit: 's', capturedAt: now, receivedAt: now },
      },
    });
    const state = {
      drones: { [droneA]: returning, [droneB]: drone(droneB) },
      participants: {},
    } as unknown as IncidentState;
    const banner = leavingNotices({
      state,
      viewer: { lat: 37.4, lng: -121.9 },
      now: now + 1_000,
    });
    expect(banner[0]?.text).toBe('Drone 1 returns to dock in ~2 min — view will be lost');

    returning.warnings.push({ name: 'landed', occurredAt: now + 120_000, recordedAt: now, seq: 5 });
    const left = leavingNotices({ state, viewedDroneId: droneA, now: now + 130_000 });
    expect(left[0]?.text).toContain('Drone 1 has left — last view');
    expect(left[0]?.suggestion).toBe('Drone 2 can cover this area');
  });

  it('offers both streams only when the drone has them, and clamps pinch zoom', () => {
    expect(offeredStreams(['video.rgb', 'video.thermal'])).toEqual(['rgb', 'thermal']);
    expect(offeredStreams(['video.rgb'])).toEqual(['rgb']);
    expect(clampZoom(8)).toBe(4);
    expect(clampZoom(0.2)).toBe(1);
  });
});
