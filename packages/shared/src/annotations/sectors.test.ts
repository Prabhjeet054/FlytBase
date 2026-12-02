import polygonClipping from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import type { AnnotationState } from '../state/types.js';
import { ringAreaM2 } from './geofence.js';
import {
  findSectorOverlap,
  multiPolygonAreaM2,
  sectorCoverage,
  sortSectorBoard,
  splitSearchArea,
  trackSegments,
  type TrackPoint,
} from './sectors.js';

// The park search area: an irregular pentagon about 300 m across.
const park = [
  [-121.922, 37.419],
  [-121.9185, 37.4192],
  [-121.918, 37.4215],
  [-121.9195, 37.423],
  [-121.9218, 37.4222],
  [-121.922, 37.419],
];

function sector(id: string, callsign: string, ring: number[][]): AnnotationState {
  return {
    id,
    incidentId: 'i',
    kind: 'polygon',
    category: 'search_sector',
    label: `Sector ${callsign}`,
    callsign,
    geometry: { type: 'Polygon', coordinates: [ring] },
    version: 1,
    status: 'active',
    createdBy: 'p',
    createdAt: 0,
  } as AnnotationState;
}

describe('splitSearchArea', () => {
  for (const mode of ['grid', 'strips'] as const) {
    it(`${mode}: 6 sectors, no overlaps, union equals the area within 0.5%`, () => {
      const pieces = splitSearchArea(park, 6, mode);
      expect(pieces).toHaveLength(6);
      for (let a = 0; a < pieces.length; a += 1) {
        for (let b = a + 1; b < pieces.length; b += 1) {
          const shared = polygonClipping.intersection([pieces[a] as [number, number][]], [
            pieces[b] as [number, number][],
          ]);
          expect(multiPolygonAreaM2(shared)).toBeLessThan(1);
        }
      }
      const union = polygonClipping.union(
        [pieces[0] as [number, number][]],
        ...pieces.slice(1).map((piece) => [piece as [number, number][]]),
      );
      const original = ringAreaM2(park);
      expect(Math.abs(multiPolygonAreaM2(union) - original) / original).toBeLessThan(0.005);
      // Equal-area cuts: every piece is close to a sixth.
      for (const piece of pieces) {
        expect(Math.abs(ringAreaM2(piece) - original / 6) / (original / 6)).toBeLessThan(0.05);
      }
    });
  }
});

describe('findSectorOverlap', () => {
  const [first, second] = splitSearchArea(park, 2, 'strips');

  it('accepts sectors that only share an edge', () => {
    expect(findSectorOverlap(second!, [sector('a', 'S-1', first!)])).toBeNull();
  });

  it('rejects an overlapping manual sector and returns the overlap', () => {
    const manual = [
      [-121.9212, 37.4195],
      [-121.919, 37.4195],
      [-121.919, 37.4215],
      [-121.9212, 37.4215],
      [-121.9212, 37.4195],
    ];
    const overlap = findSectorOverlap(manual, [sector('a', 'S-1', first!), sector('b', 'S-2', second!)]);
    expect(overlap).not.toBeNull();
    expect(overlap!.callsign).toMatch(/^S-[12]$/);
    expect(overlap!.areaM2).toBeGreaterThan(100);
    expect(overlap!.overlap[0]![0]!.length).toBeGreaterThanOrEqual(4);
  });
});

/** A searcher sweeping a sector in lanes 15 m apart, one point a second at 1.2 m/s. */
function zigZag(ring: number[][], lanes: number, startAt = 0): TrackPoint[] {
  const lngs = ring.map((point) => point[0]!);
  const lats = ring.map((point) => point[1]!);
  const [w, e, s, n] = [Math.min(...lngs), Math.max(...lngs), Math.min(...lats), Math.max(...lats)];
  const points: TrackPoint[] = [];
  const laneDeg = 15 / 111_320;
  let at = startAt;
  for (let lane = 0; lane < lanes; lane += 1) {
    const lat = s + laneDeg * (lane + 0.5);
    if (lat > n) break;
    const steps = 40;
    for (let step = 0; step <= steps; step += 1) {
      const t = lane % 2 === 0 ? step / steps : 1 - step / steps;
      points.push({ lat, lng: w + (e - w) * t, at });
      at += 3_000;
    }
  }
  return points;
}

describe('sectorCoverage', () => {
  const [s1, s2, s3] = splitSearchArea(park, 3, 'strips');

  it('rises as a zig-zag walk in S-2 continues; S-3 stays at 0%', () => {
    const walk = zigZag(s2!, 12);
    const early = sectorCoverage(s2!, trackSegments(walk.slice(0, walk.length / 4)));
    const later = sectorCoverage(s2!, trackSegments(walk));
    expect(early.percent).toBeGreaterThan(0);
    expect(later.percent).toBeGreaterThan(early.percent);
    expect(sectorCoverage(s3!, trackSegments(walk)).percent).toBe(0);
    expect(later.coveredCells.length).toBeGreaterThan(0);
    expect(s1).toBeDefined();
  });

  it('does not count a jump as walked ground', () => {
    const jump: TrackPoint[] = [
      { lat: 37.4192, lng: -121.9215, at: 0 },
      { lat: 37.4225, lng: -121.9188, at: 5_000 },
    ];
    expect(trackSegments(jump)).toHaveLength(2);
  });
});

describe('sortSectorBoard', () => {
  it('puts the least covered first', () => {
    const rows = sortSectorBoard([
      { annotationId: 'a', callsign: 'S-1', label: '', team: 'A', status: 'searching', coverage: 40, lastUpdate: 0 },
      { annotationId: 'c', callsign: 'S-3', label: '', team: 'C', status: 'assigned', coverage: 0, lastUpdate: 0 },
      { annotationId: 'b', callsign: 'S-2', label: '', team: 'B', status: 'searching', coverage: 12, lastUpdate: 0 },
    ]);
    expect(rows.map((row) => row.callsign)).toEqual(['S-3', 'S-2', 'S-1']);
  });
});
