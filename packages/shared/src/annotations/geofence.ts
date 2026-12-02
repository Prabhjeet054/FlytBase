import { haversineMeters, pointInPolygon } from '../geo.js';
import type { LatLng } from '../schemas/primitives.js';
import type { AnnotationState } from '../state/types.js';

/** How far from a no-go line its forbidden side reaches (FR-4.4). */
export const NO_GO_LINE_REACH_M = 500;

/** Categories that are boundaries: editing them creates a new version. */
export const VERSIONED_CATEGORIES = ['no_go', 'incident_area', 'search_sector', 'staging'] as const;

export function isVersionedCategory(category: string): boolean {
  return (VERSIONED_CATEGORIES as readonly string[]).includes(category);
}

const EARTH_M_PER_DEG = 111_320;

/** Flat metres east/north of an origin. Good to well under 1% within a few km. */
function local(origin: LatLng, point: LatLng): { x: number; y: number } {
  return {
    x: (point.lng - origin.lng) * EARTH_M_PER_DEG * Math.cos((origin.lat * Math.PI) / 180),
    y: (point.lat - origin.lat) * EARTH_M_PER_DEG,
  };
}

export interface LineSideResult {
  /** Distance to the line in metres. */
  distanceM: number;
  /** 'left' or 'right' of the line's drawn direction, at the nearest segment. */
  side: 'left' | 'right' | 'on';
}

/** Where a point lies relative to a polyline (nearest segment decides the side). */
export function lineSide(line: ReadonlyArray<readonly number[]>, point: LatLng): LineSideResult {
  let best: LineSideResult = { distanceM: Number.POSITIVE_INFINITY, side: 'on' };
  for (let index = 0; index + 1 < line.length; index += 1) {
    const a = { lng: line[index]![0] ?? 0, lat: line[index]![1] ?? 0 };
    const b = { lng: line[index + 1]![0] ?? 0, lat: line[index + 1]![1] ?? 0 };
    const pb = local(a, b);
    const pp = local(a, point);
    const lengthSq = pb.x * pb.x + pb.y * pb.y;
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, (pp.x * pb.x + pp.y * pb.y) / lengthSq));
    const distanceM = Math.hypot(pp.x - t * pb.x, pp.y - t * pb.y);
    if (distanceM < best.distanceM) {
      const cross = pb.x * pp.y - pb.y * pp.x;
      best = { distanceM, side: Math.abs(cross) < 1e-9 ? 'on' : cross > 0 ? 'left' : 'right' };
    }
  }
  return best;
}

/**
 * Is the point inside this zone? Polygons and circles by area; a no-go line
 * by its forbidden side within NO_GO_LINE_REACH_M.
 */
export function zoneContainsPoint(annotation: AnnotationState, point: LatLng): boolean {
  const geometry = annotation.geometry;
  if (geometry.type === 'Polygon') return pointInPolygon(point, geometry);
  if (annotation.kind === 'circle' && geometry.type === 'Point') {
    const radius = annotation.style?.radiusM;
    if (radius === undefined) return false;
    const centre = { lng: geometry.coordinates[0] ?? 0, lat: geometry.coordinates[1] ?? 0 };
    return haversineMeters(point, centre) <= radius;
  }
  if (geometry.type === 'LineString' && annotation.forbiddenSide) {
    const result = lineSide(geometry.coordinates, point);
    return result.distanceM <= NO_GO_LINE_REACH_M && result.side === annotation.forbiddenSide;
  }
  return false;
}

export interface NoGoHit {
  annotation: AnnotationState;
  /** True for a no-go line ("past the line"), false for an area ("inside"). */
  pastLine: boolean;
}

/** Active no-go zones this point is inside of (or past the line of). */
export function noGoZonesAt(
  annotations: Record<string, AnnotationState> | readonly AnnotationState[],
  point: LatLng,
): NoGoHit[] {
  const list = Array.isArray(annotations) ? annotations : Object.values(annotations);
  return list
    .filter(
      (annotation) =>
        annotation.category === 'no_go' &&
        annotation.status === 'active' &&
        zoneContainsPoint(annotation, point),
    )
    .map((annotation) => ({ annotation, pastLine: annotation.geometry.type === 'LineString' }));
}

/** The status-bar text for being inside a zone or past a line. */
export function noGoStatusText(hits: readonly NoGoHit[]): string | null {
  const first = hits[0];
  if (!first) return null;
  const name = first.annotation.callsign ?? first.annotation.label;
  return first.pastLine ? `You are past the line ${name}` : `You are inside No-go ${name}`;
}

/** Every version of a zone, oldest first, following supersedesId back from any version. */
export function zoneVersions(
  annotations: Record<string, AnnotationState>,
  id: string,
): AnnotationState[] {
  const chain: AnnotationState[] = [];
  let current: AnnotationState | undefined = annotations[id];
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current);
    current = current.supersedesId ? annotations[current.supersedesId] : undefined;
  }
  // Walk forward too, in case `id` is an older version.
  let tip = chain[chain.length - 1];
  for (;;) {
    const next = Object.values(annotations).find(
      (annotation) => tip && annotation.supersedesId === tip.id && !seen.has(annotation.id),
    );
    if (!next) break;
    seen.add(next.id);
    chain.push(next);
    tip = next;
  }
  return chain;
}

/** When a superseded version was replaced: the createdAt of the version that replaced it. */
export function replacedAt(
  annotations: Record<string, AnnotationState>,
  annotation: AnnotationState,
): number | undefined {
  return Object.values(annotations).find((item) => item.supersedesId === annotation.id)?.createdAt;
}

/** Rough area of a polygon ring in m² (for "expanded" vs "reduced"). */
export function ringAreaM2(ring: ReadonlyArray<readonly number[]>): number {
  if (ring.length < 4) return 0;
  const origin = { lng: ring[0]![0] ?? 0, lat: ring[0]![1] ?? 0 };
  let sum = 0;
  for (let index = 0; index + 1 < ring.length; index += 1) {
    const a = local(origin, { lng: ring[index]![0] ?? 0, lat: ring[index]![1] ?? 0 });
    const b = local(origin, { lng: ring[index + 1]![0] ?? 0, lat: ring[index + 1]![1] ?? 0 });
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function zoneAreaM2(annotation: AnnotationState): number | null {
  if (annotation.geometry.type === 'Polygon') return ringAreaM2(annotation.geometry.coordinates[0] ?? []);
  if (annotation.kind === 'circle' && annotation.style?.radiusM) {
    return Math.PI * annotation.style.radiusM ** 2;
  }
  return null;
}

/** "EXPANDED", "REDUCED" or "MOVED" for a new zone version against the one it replaced. */
export function zoneChangeVerb(previous: AnnotationState, next: AnnotationState): string {
  const before = zoneAreaM2(previous);
  const after = zoneAreaM2(next);
  if (before !== null && after !== null && before > 0) {
    if (after > before * 1.02) return 'EXPANDED';
    if (after < before * 0.98) return 'REDUCED';
  }
  return 'CHANGED';
}
