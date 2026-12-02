import type { AnnotationKind } from '../schemas/annotation.js';
import type { Geometry } from '../schemas/geometry.js';

export type GeometryCheck = { ok: true } | { ok: false; reason: string };

const MAX_CIRCLE_RADIUS_M = 5_000;

type Pt = readonly [number, number];

function toPt(position: readonly number[]): Pt {
  return [position[0] ?? Number.NaN, position[1] ?? Number.NaN];
}

function samePoint(a: Pt, b: Pt): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function orientation(a: Pt, b: Pt, c: Pt): number {
  const value = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
  if (Math.abs(value) < 1e-18) return 0;
  return value > 0 ? 1 : 2;
}

function onSegment(a: Pt, b: Pt, c: Pt): boolean {
  return (
    b[0] <= Math.max(a[0], c[0]) &&
    b[0] >= Math.min(a[0], c[0]) &&
    b[1] <= Math.max(a[1], c[1]) &&
    b[1] >= Math.min(a[1], c[1])
  );
}

/** True when segments p1-q1 and p2-q2 intersect (including touching). */
export function segmentsIntersect(p1: Pt, q1: Pt, p2: Pt, q2: Pt): boolean {
  const o1 = orientation(p1, q1, p2);
  const o2 = orientation(p1, q1, q2);
  const o3 = orientation(p2, q2, p1);
  const o4 = orientation(p2, q2, q1);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}

/** A closed ring crosses itself when two non-adjacent edges intersect. */
export function ringSelfIntersects(ring: ReadonlyArray<readonly number[]>): boolean {
  const points = ring.map(toPt);
  const closed = points.length > 1 && samePoint(points[0]!, points[points.length - 1]!);
  const vertices = closed ? points.slice(0, -1) : points;
  const count = vertices.length;
  for (let i = 0; i < count; i += 1) {
    const a1 = vertices[i]!;
    const a2 = vertices[(i + 1) % count]!;
    for (let j = i + 1; j < count; j += 1) {
      const adjacent = j === i + 1 || (i === 0 && j === count - 1);
      if (adjacent) continue;
      const b1 = vertices[j]!;
      const b2 = vertices[(j + 1) % count]!;
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

function distinctCount(points: readonly Pt[]): number {
  return new Set(points.map((point) => `${point[0]},${point[1]}`)).size;
}

/** Validate an annotation's geometry before it enters the log. */
export function validateAnnotationGeometry(
  kind: AnnotationKind,
  geometry: Geometry,
  style?: { radiusM?: number },
): GeometryCheck {
  const finite = (position: readonly number[]) =>
    Number.isFinite(position[0]) && Number.isFinite(position[1]);
  switch (geometry.type) {
    case 'Point':
      if (!finite(geometry.coordinates)) return { ok: false, reason: 'Point has no position.' };
      if (kind === 'circle') {
        const radius = style?.radiusM;
        if (radius === undefined || !(radius > 0)) {
          return { ok: false, reason: 'A circle needs a radius.' };
        }
        if (radius > MAX_CIRCLE_RADIUS_M) {
          return { ok: false, reason: 'A circle can be at most 5 km across its radius.' };
        }
      }
      return { ok: true };
    case 'LineString': {
      if (!geometry.coordinates.every(finite)) return { ok: false, reason: 'Line has a bad point.' };
      if (distinctCount(geometry.coordinates.map(toPt)) < 2) {
        return { ok: false, reason: 'A line needs at least 2 different points.' };
      }
      return { ok: true };
    }
    case 'Polygon': {
      const ring = geometry.coordinates[0];
      if (!ring || !ring.every(finite)) return { ok: false, reason: 'Area has a bad point.' };
      const points = ring.map(toPt);
      const closed = points.length > 1 && samePoint(points[0]!, points[points.length - 1]!);
      const vertices = closed ? points.slice(0, -1) : points;
      if (distinctCount(vertices) < 3) {
        return { ok: false, reason: 'An area needs at least 3 points.' };
      }
      if (!closed) return { ok: false, reason: 'An area must be closed.' };
      if (ringSelfIntersects(ring)) {
        return { ok: false, reason: 'An area cannot cross itself.' };
      }
      return { ok: true };
    }
  }
}
