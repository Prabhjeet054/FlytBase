import { describe, expect, it } from 'vitest';
import { priorityOf, Priority } from '../priority.js';
import { incidentEventSchema, type IncidentEvent } from '../schemas/incident-event.js';
import { buildState } from '../state/reducer.js';
import type { AnnotationState } from '../state/types.js';
import {
  lineSide,
  noGoStatusText,
  noGoZonesAt,
  replacedAt,
  zoneChangeVerb,
  zoneContainsPoint,
  zoneVersions,
} from './geofence.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222221';
const z1v1 = '55555555-5555-4555-8555-555555555551';
const z1v2 = '55555555-5555-4555-8555-555555555552';

function square(centreLng: number, centreLat: number, halfDeg: number): number[][] {
  return [
    [centreLng - halfDeg, centreLat - halfDeg],
    [centreLng - halfDeg, centreLat + halfDeg],
    [centreLng + halfDeg, centreLat + halfDeg],
    [centreLng + halfDeg, centreLat - halfDeg],
    [centreLng - halfDeg, centreLat - halfDeg],
  ];
}

function zone(overrides: Partial<AnnotationState>): AnnotationState {
  return {
    id: z1v1,
    incidentId,
    kind: 'polygon',
    category: 'no_go',
    label: 'No entry — collapse risk',
    callsign: 'Z-1',
    geometry: { type: 'Polygon', coordinates: [square(-121.9, 37.4, 0.0005)] },
    version: 1,
    status: 'active',
    createdBy: ownerId,
    createdAt: 1_000,
    ...overrides,
  } as AnnotationState;
}

// A no-go line running west → east along latitude 37.4.
const eastward = zone({
  kind: 'line',
  callsign: 'Z-2',
  label: 'Nobody past this line',
  geometry: {
    type: 'LineString',
    coordinates: [
      [-121.905, 37.4],
      [-121.895, 37.4],
    ],
  },
  forbiddenSide: 'left',
});

describe('no-go lines', () => {
  it('knows which side of the drawn direction a point is on', () => {
    // Travelling east, north is on the left.
    expect(lineSide(eastward.geometry.coordinates as number[][], { lat: 37.401, lng: -121.9 }).side).toBe('left');
    expect(lineSide(eastward.geometry.coordinates as number[][], { lat: 37.399, lng: -121.9 }).side).toBe('right');
  });

  it('forbids the chosen side only within 500 m of the line', () => {
    expect(zoneContainsPoint(eastward, { lat: 37.401, lng: -121.9 })).toBe(true);
    expect(zoneContainsPoint(eastward, { lat: 37.399, lng: -121.9 })).toBe(false);
    // About 670 m north: past the reach.
    expect(zoneContainsPoint(eastward, { lat: 37.406, lng: -121.9 })).toBe(false);
  });

  it('says "past the line" for lines and "inside" for areas', () => {
    const north = { lat: 37.4002, lng: -121.9 };
    expect(noGoStatusText(noGoZonesAt([eastward], north))).toBe('You are past the line Z-2');
    expect(noGoStatusText(noGoZonesAt([zone({})], { lat: 37.4, lng: -121.9 }))).toBe(
      'You are inside No-go Z-1',
    );
    expect(noGoStatusText(noGoZonesAt([zone({ status: 'superseded' })], { lat: 37.4, lng: -121.9 }))).toBeNull();
  });
});

describe('zone versions', () => {
  const old = zone({ status: 'superseded' });
  const next = zone({
    id: z1v2,
    version: 2,
    supersedesId: z1v1,
    createdAt: 5_000,
    geometry: { type: 'Polygon', coordinates: [square(-121.9, 37.4, 0.001)] },
  });
  const annotations = { [old.id]: old, [next.id]: next };

  it('follows the version chain from either end', () => {
    expect(zoneVersions(annotations, z1v2).map((item) => item.version)).toEqual([1, 2]);
    expect(zoneVersions(annotations, z1v1).map((item) => item.version)).toEqual([1, 2]);
    expect(replacedAt(annotations, old)).toBe(5_000);
  });

  it('calls a bigger area EXPANDED', () => {
    expect(zoneChangeVerb(old, next)).toBe('EXPANDED');
    expect(zoneChangeVerb(next, old)).toBe('REDUCED');
  });
});

function event(seq: number, type: IncidentEvent['type'], payload: unknown, recordedAt: number): IncidentEvent {
  return incidentEventSchema.parse({
    seq,
    incidentId,
    type,
    actor: { kind: 'participant', id: ownerId },
    occurredAt: recordedAt,
    recordedAt,
    prevHash: seq === 1 ? '' : `hash-${seq - 1}`,
    hash: `hash-${seq}`,
    payload,
  });
}

describe('zone changes in the log', () => {
  const created = event(
    1,
    'annotation.created',
    {
      ...zone({}),
    },
    1_000,
  );
  const expanded = event(
    2,
    'annotation.updated',
    {
      ...zone({
        id: z1v2,
        version: 2,
        supersedesId: z1v1,
        createdAt: 5_000,
        geometry: { type: 'Polygon', coordinates: [square(-121.9, 37.4, 0.001)] },
      }),
    },
    5_000,
  );

  it('are P0', () => {
    expect(priorityOf(created)).toBe(Priority.P0);
    expect(priorityOf(expanded)).toBe(Priority.P0);
  });

  it('keep both versions; review before the change shows the old boundary as active', () => {
    const now = buildState([created, expanded]);
    expect(now.annotations[z1v1]?.status).toBe('superseded');
    expect(now.annotations[z1v2]?.status).toBe('active');

    const before = buildState([created, expanded], 4_999);
    expect(before.annotations[z1v1]?.status).toBe('active');
    expect(before.annotations[z1v2]).toBeUndefined();
  });
});
