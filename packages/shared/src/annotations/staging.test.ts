import { describe, expect, it } from 'vitest';
import { bearingDeg, haversineMeters, pointInPolygon } from '../geo.js';
import type { AnnotationState, DroneState } from '../state/types.js';
import {
  angleBetween,
  areaGrowth,
  areaIncluding,
  assessStaging,
  currentWind,
  destination,
  downwindDeg,
  droneWind,
  hotspotsOutsideArea,
  insidePlume,
  plumeCone,
  ringCentre,
  upwindCheck,
} from './staging.js';

const centre = { lat: 37.4, lng: -121.9 };
// Wind from the west (270°): smoke drifts east.
const westerly = { fromDeg: 270 };

function square(halfM: number, at = centre): number[][] {
  const n = destination(at, 0, halfM).lat - at.lat;
  const e = destination(at, 90, halfM).lng - at.lng;
  return [
    [at.lng - e, at.lat - n],
    [at.lng - e, at.lat + n],
    [at.lng + e, at.lat + n],
    [at.lng + e, at.lat - n],
    [at.lng - e, at.lat - n],
  ];
}

describe('upwind and plume', () => {
  it('is upwind when the candidate is opposite the downwind direction', () => {
    const west = destination(centre, 270, 300);
    expect(upwindCheck(west, centre, westerly)).toMatchObject({ upwind: true });
    expect(upwindCheck(west, centre, westerly).angleDeg).toBeLessThan(1);
    const east = destination(centre, 90, 300);
    expect(upwindCheck(east, centre, westerly).upwind).toBe(false);
  });

  it('is inside the plume cone downwind, within 15° either side and 800 m', () => {
    expect(insidePlume(destination(centre, 90, 400), centre, westerly)).toBe(true);
    expect(insidePlume(destination(centre, 100, 400), centre, westerly)).toBe(true);
    expect(insidePlume(destination(centre, 110, 400), centre, westerly)).toBe(false);
    expect(insidePlume(destination(centre, 90, 900), centre, westerly)).toBe(false);
    expect(insidePlume(destination(centre, 270, 400), centre, westerly)).toBe(false);
  });

  it('draws the cone along the wind direction, 30° wide and 800 m long', () => {
    const ring = plumeCone(centre, westerly);
    expect(ring[0]).toEqual([centre.lng, centre.lat]);
    expect(ring[ring.length - 1]).toEqual([centre.lng, centre.lat]);
    const arc = ring.slice(1, -1).map(([lng, lat]) => ({ lng: lng!, lat: lat! }));
    for (const point of arc) {
      expect(haversineMeters(centre, point)).toBeCloseTo(800, -1);
      expect(angleBetween(bearingDeg(centre, point), downwindDeg(westerly))).toBeLessThanOrEqual(15.01);
    }
    const middle = arc[Math.floor(arc.length / 2)]!;
    expect(angleBetween(bearingDeg(centre, middle), 90)).toBeLessThan(1);
    // A point inside the drawn cone is inside the plume test, and vice versa.
    const inside = destination(centre, 92, 500);
    expect(pointInPolygon(inside, { type: 'Polygon', coordinates: [ring] })).toBe(true);
    expect(insidePlume(inside, centre, westerly)).toBe(true);
  });
});

describe('assessStaging', () => {
  it('reports upwind, plume, edge distance and nearest road', () => {
    const ring = square(50);
    const candidate = destination(centre, 270, 250);
    const result = assessStaging({
      candidate,
      areaRing: ring,
      wind: westerly,
      roads: [
        {
          label: 'Access road west',
          coordinates: [
            [destination(centre, 270, 300).lng, centre.lat - 0.002],
            [destination(centre, 270, 300).lng, centre.lat + 0.002],
          ],
        },
        { label: 'Access road east', coordinates: [[-121.89, 37.39], [-121.89, 37.41]] },
      ],
    });
    expect(result.upwind).toBe(true);
    expect(result.inPlume).toBe(false);
    expect(result.edgeDistanceM).toBeGreaterThan(190);
    expect(result.edgeDistanceM).toBeLessThan(210);
    expect(result.road?.label).toBe('Access road west');
    expect(result.road?.distanceM).toBeCloseTo(50, -1);
  });
});

function drone(fields: Record<string, number>, capturedAt = 1_000): DroneState {
  return {
    id: 'd1',
    name: 'Drone 1',
    model: 'sim',
    source: 'sim',
    capabilities: [],
    status: 'flying',
    lastTelemetryAt: capturedAt,
    attached: true,
    telemetry: Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, { value, capturedAt, receivedAt: capturedAt }]),
    ),
    streamState: 'live',
    warnings: [],
  } as unknown as DroneState;
}

describe('wind', () => {
  it('reads wind_mps and wind_dir_deg from open telemetry fields', () => {
    expect(droneWind(drone({ wind_mps: 6, wind_dir_deg: 250 }))).toMatchObject({
      speedMps: 6,
      fromDeg: 250,
      source: 'drone',
      sourceLabel: 'Drone 1',
    });
    expect(droneWind(drone({ altitude_m: 40 }))).toBeNull();
  });

  it('uses whichever reading is freshest', () => {
    const drones = { d1: drone({ wind_mps: 6, wind_dir_deg: 250 }, 1_000) };
    expect(currentWind({ drones, manual: { speedMps: 3, fromDeg: 90, setAt: 5_000 } })?.source).toBe(
      'manual',
    );
    expect(currentWind({ drones, manual: { speedMps: 3, fromDeg: 90, setAt: 500 } })?.source).toBe('drone');
  });
});

function area(id: string, halfM: number, createdAt: number): AnnotationState {
  return {
    id,
    incidentId: 'i',
    kind: 'polygon',
    category: 'incident_area',
    label: 'Incident area',
    geometry: { type: 'Polygon', coordinates: [square(halfM)] },
    version: 1,
    status: 'active',
    createdBy: 'p',
    createdAt,
  } as AnnotationState;
}

describe('incident area', () => {
  it('reports growth over the last 20 minutes', () => {
    const growth = areaGrowth([area('a', 50, 0), area('b', 57, 20 * 60_000)]);
    expect(growth?.minutes).toBe(20);
    expect(growth?.percent).toBeGreaterThanOrEqual(29);
    expect(growth?.percent).toBeLessThanOrEqual(31);
  });

  it('suggests an area that includes a hotspot outside it', () => {
    const current = area('a', 50, 0);
    const hotspot = destination(centre, 45, 150);
    const drones = {
      d1: {
        ...drone({}),
        warnings: [
          {
            name: 'detection',
            detection: { label: 'hotspot', confidence: 0.9, ...hotspot, streamId: 's' },
            occurredAt: 10,
            recordedAt: 10,
            seq: 7,
          },
          {
            name: 'detection',
            detection: { label: 'hotspot', confidence: 0.9, ...centre, streamId: 's' },
            occurredAt: 11,
            recordedAt: 11,
            seq: 8,
          },
        ],
      } as unknown as DroneState,
    };
    const outside = hotspotsOutsideArea(drones, current, 0);
    expect(outside.map((item) => item.seq)).toEqual([7]);
    const grown = areaIncluding(
      current.geometry.type === 'Polygon' ? current.geometry.coordinates[0]! : [],
      hotspot,
    );
    expect(pointInPolygon(hotspot, { type: 'Polygon', coordinates: [grown] })).toBe(true);
    expect(pointInPolygon(ringCentre(grown), { type: 'Polygon', coordinates: [grown] })).toBe(true);
  });
});
