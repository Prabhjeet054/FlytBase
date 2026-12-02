import { pointInPolygon } from '../geo.js';
import type { LatLng } from '../schemas/primitives.js';
import { lineSide } from '../annotations/geofence.js';

/** Quick tags offered under a photo caption (§6.3). */
export const PHOTO_TAGS = [
  'Gas leak',
  'Fire spread',
  'Injured person',
  'Structural damage',
  'Water level',
  'Blocked access',
] as const;
export type PhotoTag = (typeof PHOTO_TAGS)[number];

/** Upload limits for field photos. */
export const PHOTO_LIMITS = {
  /** Largest raw file a phone may hand us before compression. */
  rawMaxBytes: 15 * 1024 * 1024,
  /** Largest compressed full image the server accepts. */
  fullMaxBytes: 4 * 1024 * 1024,
  thumbMaxBytes: 256 * 1024,
  chunkBytes: 64 * 1024,
  fullLongEdgePx: 1600,
  thumbLongEdgePx: 320,
  fullTargetBytes: 250 * 1024,
  thumbTargetBytes: 15 * 1024,
} as const;

export interface SiteFeatureLike {
  properties: { label: string; category: string };
  geometry:
    | { type: 'Point'; coordinates: readonly number[] }
    | { type: 'LineString'; coordinates: ReadonlyArray<readonly number[]> }
    | { type: 'Polygon'; coordinates: ReadonlyArray<ReadonlyArray<readonly number[]>> };
}

/** Roads and the site outline say little about where a photo was taken. */
const IGNORED_CATEGORIES = new Set(['road', 'boundary', 'site_boundary', 'path']);

function metres(a: LatLng, b: LatLng): number {
  const dx = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  const dy = (b.lat - a.lat) * 111_320;
  return Math.hypot(dx, dy);
}

/** The named structure closest to a point, e.g. "Building C", within `maxM`. */
export function nearestSiteFeature(
  features: readonly SiteFeatureLike[],
  point: LatLng,
  maxM = 150,
): { label: string; distanceM: number; inside: boolean } | null {
  let best: { label: string; distanceM: number; inside: boolean } | null = null;
  for (const feature of features) {
    if (IGNORED_CATEGORIES.has(feature.properties.category)) continue;
    const { geometry } = feature;
    let distanceM: number;
    let inside = false;
    if (geometry.type === 'Point') {
      distanceM = metres(point, { lng: geometry.coordinates[0] ?? 0, lat: geometry.coordinates[1] ?? 0 });
    } else if (geometry.type === 'LineString') {
      distanceM = lineSide(geometry.coordinates, point).distanceM;
    } else {
      const ring = geometry.coordinates[0] ?? [];
      inside = pointInPolygon(point, {
        type: 'Polygon',
        coordinates: [ring.map((position) => [position[0] ?? 0, position[1] ?? 0])],
      });
      distanceM = inside ? 0 : lineSide(ring, point).distanceM;
    }
    if (distanceM <= maxM && (!best || distanceM < best.distanceM)) {
      best = { label: feature.properties.label, distanceM, inside };
    }
  }
  return best;
}

/** "in Building C" / "9 m from Building C". */
export function describePhotoPlace(nearest: { label: string; distanceM: number; inside: boolean } | null): string {
  if (!nearest) return 'No named structure nearby';
  if (nearest.inside) return `In ${nearest.label}`;
  return `${Math.max(1, Math.round(nearest.distanceM))} m from ${nearest.label}`;
}

/** Number of chunks needed for a byte count. */
export function chunkCount(bytes: number, chunkBytes: number = PHOTO_LIMITS.chunkBytes): number {
  return Math.max(1, Math.ceil(bytes / chunkBytes));
}

/** Image type from the first bytes, independent of file name or declared type. */
export function sniffImageType(head: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (
    head.length >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47
  ) {
    return 'image/png';
  }
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (head.length >= 12 && ascii(4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)$/.test(ascii(8, 12))) {
    return 'image/heic';
  }
  return null;
}
