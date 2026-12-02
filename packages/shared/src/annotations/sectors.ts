import polygonClipping, { type MultiPolygon, type Polygon as ClipPolygon } from 'polygon-clipping';
import { pointInPolygon } from '../geo.js';
import type { LatLng } from '../schemas/primitives.js';
import type { AnnotationState } from '../state/types.js';
import { ringAreaM2 } from './geofence.js';

export const SECTOR_STATUSES = [
  'unassigned',
  'assigned',
  'searching',
  'cleared',
  'needs_re_search',
] as const;
export type SectorStatus = (typeof SECTOR_STATUSES)[number];

export const SECTOR_STATUS_LABELS: Record<SectorStatus, string> = {
  unassigned: 'Unassigned',
  assigned: 'Assigned',
  searching: 'Searching',
  cleared: 'Cleared',
  needs_re_search: 'Needs re-search',
};

/** Coverage counts ground within this distance of a searcher's track. */
export const COVERAGE_BUFFER_M = 10;
/** Overlap smaller than this is treated as a shared edge, not an overlap. */
export const OVERLAP_TOLERANCE_M2 = 1;

type Ring = number[][];

function toClip(ring: ReadonlyArray<readonly number[]>): ClipPolygon {
  return [ring.map((point) => [point[0] ?? 0, point[1] ?? 0] as [number, number])];
}

export function multiPolygonAreaM2(multi: MultiPolygon): number {
  let total = 0;
  for (const polygon of multi) {
    const [outer, ...holes] = polygon;
    if (!outer) continue;
    total += ringAreaM2(outer);
    for (const hole of holes) total -= ringAreaM2(hole);
  }
  return total;
}

/** Status of a sector: explicit, or implied by whether a team is assigned. */
export function sectorStatus(annotation: Pick<AnnotationState, 'sectorStatus' | 'assignedTeam'>): SectorStatus {
  return annotation.sectorStatus ?? (annotation.assignedTeam ? 'assigned' : 'unassigned');
}

function bbox(ring: ReadonlyArray<readonly number[]>): [number, number, number, number] {
  const lngs = ring.map((point) => point[0] ?? 0);
  const lats = ring.map((point) => point[1] ?? 0);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

function clipToBox(polygon: ClipPolygon, box: [number, number, number, number]): MultiPolygon {
  const [w, s, e, n] = box;
  return polygonClipping.intersection(polygon, [
    [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ],
  ]);
}

/**
 * Cut a polygon into `count` equal-area strips along one axis. Cut positions are
 * found by bisection, so strips match in area even for irregular outlines.
 */
function equalAreaStrips(polygon: ClipPolygon, count: number, axis: 'lng' | 'lat'): MultiPolygon[] {
  const outer = polygon[0] ?? [];
  const [w, s, e, n] = bbox(outer);
  const total = multiPolygonAreaM2([polygon]);
  const lo = axis === 'lng' ? w : s;
  const hi = axis === 'lng' ? e : n;
  const areaBefore = (cut: number) =>
    multiPolygonAreaM2(clipToBox(polygon, axis === 'lng' ? [w - 1, s - 1, cut, n + 1] : [w - 1, s - 1, e + 1, cut]));
  const cuts: number[] = [lo];
  for (let index = 1; index < count; index += 1) {
    const target = (total * index) / count;
    let a = cuts[cuts.length - 1]!;
    let b = hi;
    for (let step = 0; step < 50; step += 1) {
      const mid = (a + b) / 2;
      if (areaBefore(mid) < target) a = mid;
      else b = mid;
    }
    cuts.push((a + b) / 2);
  }
  cuts.push(hi);
  const strips: MultiPolygon[] = [];
  for (let index = 0; index < count; index += 1) {
    const from = index === 0 ? lo - 1 : cuts[index]!;
    const to = index === count - 1 ? hi + 1 : cuts[index + 1]!;
    strips.push(
      clipToBox(
        polygon,
        axis === 'lng' ? [from, s - 1, to, n + 1] : [w - 1, from, e + 1, to],
      ),
    );
  }
  return strips;
}

function largestRing(multi: MultiPolygon): Ring | null {
  let best: Ring | null = null;
  let bestArea = -1;
  for (const polygon of multi) {
    const outer = polygon[0];
    if (!outer) continue;
    const area = ringAreaM2(outer);
    if (area > bestArea) {
      bestArea = area;
      best = outer.map((point) => [point[0], point[1]]);
    }
  }
  return best;
}

function gridShape(count: number): [number, number] {
  let rows = Math.floor(Math.sqrt(count));
  while (rows > 1 && count % rows !== 0) rows -= 1;
  return [rows, count / rows];
}

/**
 * Split a search area into `count` sectors that do not overlap and together
 * cover the area: equal-area strips (along the longer side), or a grid of
 * equal-area rows, each cut into equal-area cells. A piece that a concave
 * outline splits in two keeps its larger part.
 */
export function splitSearchArea(
  ring: ReadonlyArray<readonly number[]>,
  count: number,
  mode: 'grid' | 'strips' = 'grid',
): Ring[] {
  const n = Math.max(1, Math.min(48, Math.floor(count)));
  const polygon = toClip(ring);
  const [w, s, e, nb] = bbox(ring);
  const midLat = (s + nb) / 2;
  const wide = (e - w) * Math.cos((midLat * Math.PI) / 180) >= nb - s;
  if (mode === 'strips' || n === 1) {
    return equalAreaStrips(polygon, n, wide ? 'lng' : 'lat').flatMap((multi) => {
      const piece = largestRing(multi);
      return piece ? [piece] : [];
    });
  }
  const [rows, cols] = gridShape(n);
  const rowAxis = wide ? 'lat' : 'lng';
  const colAxis = wide ? 'lng' : 'lat';
  return equalAreaStrips(polygon, rows, rowAxis).flatMap((row) => {
    const rowRing = largestRing(row);
    if (!rowRing) return [];
    return equalAreaStrips(toClip(rowRing), cols, colAxis).flatMap((multi) => {
      const piece = largestRing(multi);
      return piece ? [piece] : [];
    });
  });
}

export interface SectorOverlap {
  annotationId: string;
  callsign?: string;
  /** The shared ground, as MultiPolygon coordinates. */
  overlap: number[][][][];
  areaM2: number;
}

/** The first active sector this ring overlaps, with the overlapping ground. */
export function findSectorOverlap(
  ring: ReadonlyArray<readonly number[]>,
  sectors: readonly AnnotationState[],
  ignoreId?: string,
): SectorOverlap | null {
  const candidate = toClip(ring);
  for (const sector of sectors) {
    if (
      sector.category !== 'search_sector' ||
      sector.status !== 'active' ||
      sector.id === ignoreId ||
      sector.geometry.type !== 'Polygon'
    ) {
      continue;
    }
    const overlap = polygonClipping.intersection(candidate, toClip(sector.geometry.coordinates[0] ?? []));
    const areaM2 = multiPolygonAreaM2(overlap);
    if (areaM2 > OVERLAP_TOLERANCE_M2) {
      return {
        annotationId: sector.id,
        ...(sector.callsign ? { callsign: sector.callsign } : {}),
        overlap: overlap.map((polygon) => polygon.map((part) => part.map(([x, y]) => [x, y]))),
        areaM2,
      };
    }
  }
  return null;
}

function local(origin: LatLng, point: LatLng) {
  return {
    x: (point.lng - origin.lng) * 111_320 * Math.cos((origin.lat * Math.PI) / 180),
    y: (point.lat - origin.lat) * 111_320,
  };
}

function segmentDistance(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

export interface TrackPoint {
  lat: number;
  lng: number;
  at: number;
}

/** Split a time-ordered track where the phone jumped or went quiet, so gaps are not "walked". */
export function trackSegments(
  points: readonly TrackPoint[],
  options: { maxGapMs?: number; maxJumpM?: number } = {},
): TrackPoint[][] {
  const maxGapMs = options.maxGapMs ?? 120_000;
  const maxJumpM = options.maxJumpM ?? 150;
  const sorted = [...points].sort((left, right) => left.at - right.at);
  const segments: TrackPoint[][] = [];
  let current: TrackPoint[] = [];
  for (const point of sorted) {
    const last = current[current.length - 1];
    if (last) {
      const jump = Math.hypot(local(last, point).x, local(last, point).y);
      if (point.at - last.at > maxGapMs || jump > maxJumpM) {
        segments.push(current);
        current = [];
      }
    }
    current.push(point);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export interface SectorCoverage {
  percent: number;
  /** Centres of covered cells, for the coverage heat layer. */
  coveredCells: Array<[number, number]>;
  cellCount: number;
}

/**
 * Share of a sector within COVERAGE_BUFFER_M of any track, measured on a grid
 * of `cellM` cells inside the sector.
 */
export function sectorCoverage(
  ring: ReadonlyArray<readonly number[]>,
  tracks: ReadonlyArray<readonly TrackPoint[]>,
  options: { bufferM?: number; cellM?: number } = {},
): SectorCoverage {
  const bufferM = options.bufferM ?? COVERAGE_BUFFER_M;
  const [w, s, e, n] = bbox(ring);
  const origin = { lng: w, lat: s };
  const widthM = local(origin, { lng: e, lat: s }).x;
  const heightM = local(origin, { lng: w, lat: n }).y;
  // Keep the grid near 2,500 cells whatever the sector size.
  const cellM = options.cellM ?? Math.max(2, Math.sqrt((widthM * heightM) / 2_500));
  const geometry = { type: 'Polygon' as const, coordinates: [ring.map((point) => [point[0] ?? 0, point[1] ?? 0])] };
  const segments = tracks
    .filter((track) => track.length > 0)
    .map((track) => track.map((point) => local(origin, point)));
  const degLng = cellM / (111_320 * Math.cos((origin.lat * Math.PI) / 180));
  const degLat = cellM / 111_320;
  let cells = 0;
  const covered: Array<[number, number]> = [];
  for (let lat = s + degLat / 2; lat < n; lat += degLat) {
    for (let lng = w + degLng / 2; lng < e; lng += degLng) {
      if (!pointInPolygon({ lat, lng }, geometry)) continue;
      cells += 1;
      const p = local(origin, { lat, lng });
      const hit = segments.some((track) => {
        if (track.length === 1) return Math.hypot(p.x - track[0]!.x, p.y - track[0]!.y) <= bufferM;
        for (let index = 0; index + 1 < track.length; index += 1) {
          if (segmentDistance(p, track[index]!, track[index + 1]!) <= bufferM) return true;
        }
        return false;
      });
      if (hit) covered.push([lng, lat]);
    }
  }
  return {
    percent: cells === 0 ? 0 : Math.round((covered.length / cells) * 1000) / 10,
    coveredCells: covered,
    cellCount: cells,
  };
}

export interface SectorBoardRow {
  annotationId: string;
  callsign: string;
  label: string;
  team: string | null;
  status: SectorStatus;
  coverage: number;
  lastUpdate: number;
}

/** The coordinator's board: least covered first, then by callsign. */
export function sortSectorBoard(rows: readonly SectorBoardRow[]): SectorBoardRow[] {
  return [...rows].sort(
    (left, right) =>
      left.coverage - right.coverage ||
      left.callsign.localeCompare(right.callsign, undefined, { numeric: true }),
  );
}

/** Which active sector a point is in, if any. */
export function sectorAt(
  annotations: Record<string, AnnotationState> | readonly AnnotationState[],
  point: LatLng,
): AnnotationState | undefined {
  const list = Array.isArray(annotations) ? annotations : Object.values(annotations);
  return list.find(
    (annotation) =>
      annotation.category === 'search_sector' &&
      annotation.status === 'active' &&
      annotation.geometry.type === 'Polygon' &&
      pointInPolygon(point, annotation.geometry),
  );
}
