import { haversineMeters, pointInPolygon } from '@lir/shared';
import type { SiteCollection } from '../sites.js';

export interface DetectionPlace {
  label: string;
  phrase: string;
}

type SiteFeature = SiteCollection['features'][number];

export function detectionPlace(
  site: SiteCollection | undefined,
  lat: number,
  lng: number,
): DetectionPlace | undefined {
  if (!site) return undefined;
  const inside = site.features.filter(
    (feature) =>
      feature.geometry.type === 'Polygon' && pointInPolygon({ lat, lng }, feature.geometry),
  );
  const chosen =
    inside.sort((a, b) => polygonArea(a) - polygonArea(b))[0] ?? nearestFeature(site, lat, lng);
  if (!chosen) return undefined;
  const label = chosen.properties.label;
  const phrase = chosen.properties.category === 'building' ? `roof of ${label}` : label;
  return { label, phrase };
}

export function detectionAlertMessage(input: {
  streamId: string;
  label: string;
  place?: string;
}): string {
  const where = input.place ? ` on ${input.place}` : '';
  return `${streamTitle(input.streamId)}: ${input.label} detected${where}`;
}

function streamTitle(streamId: string): string {
  if (streamId === 'rgb') return 'RGB';
  if (streamId === 'thermal') return 'Thermal';
  return streamId.slice(0, 1).toUpperCase() + streamId.slice(1);
}

function nearestFeature(site: SiteCollection, lat: number, lng: number): SiteFeature | undefined {
  let best: SiteFeature | undefined;
  let bestMeters = Number.POSITIVE_INFINITY;
  for (const feature of site.features) {
    const point = featurePoint(feature);
    if (!point) continue;
    const meters = haversineMeters({ lat, lng }, point);
    if (meters < bestMeters) {
      best = feature;
      bestMeters = meters;
    }
  }
  return best;
}

function featurePoint(feature: SiteFeature): { lat: number; lng: number } | undefined {
  const geometry = feature.geometry;
  if (geometry.type === 'Point') {
    return { lng: geometry.coordinates[0]!, lat: geometry.coordinates[1]! };
  }
  if (geometry.type === 'LineString') {
    const mid = geometry.coordinates[Math.floor(geometry.coordinates.length / 2)];
    return mid ? { lng: mid[0]!, lat: mid[1]! } : undefined;
  }
  const ring = geometry.coordinates[0];
  if (!ring || ring.length === 0) return undefined;
  let lng = 0;
  let lat = 0;
  const count = ring.length - 1;
  for (let index = 0; index < count; index += 1) {
    lng += ring[index]![0]!;
    lat += ring[index]![1]!;
  }
  return { lng: lng / count, lat: lat / count };
}

function polygonArea(feature: SiteFeature): number {
  if (feature.geometry.type !== 'Polygon') return Number.POSITIVE_INFINITY;
  const ring = feature.geometry.coordinates[0] ?? [];
  let sum = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const current = ring[index]!;
    const next = ring[index + 1]!;
    sum += current[0]! * next[1]! - next[0]! * current[1]!;
  }
  return Math.abs(sum / 2);
}
