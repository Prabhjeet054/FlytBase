import {
  bearingDeg,
  cameraFootprint,
  haversineMeters,
  imagePointToGround,
  pointInPolygon,
  type Annotation,
  type CameraPose,
  type DroneState,
  type LatLng,
  type PolygonGeometry,
} from '@lir/shared';
import type { SiteFeature } from '../api';

export type LiveStreamId = 'rgb' | 'thermal';

export interface GatePoint {
  lat: number;
  lng: number;
  label: string;
}

export function offeredStreams(capabilities: readonly string[]): LiveStreamId[] {
  const streams: LiveStreamId[] = [];
  if (capabilities.some((item) => item === 'video.rgb' || item === 'rgb')) streams.push('rgb');
  if (capabilities.some((item) => item === 'video.thermal' || item === 'thermal')) {
    streams.push('thermal');
  }
  return streams;
}

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(1, value));
}

export function imageNorm(x: number, y: number, zoom: number): { x: number; y: number } {
  const scale = clampZoom(zoom);
  return { x: (x - 0.5) / scale + 0.5, y: (y - 0.5) / scale + 0.5 };
}

export function poseFromDrone(drone: DroneState): CameraPose | null {
  if (!drone.position || !drone.camera || drone.camera.altM <= 0) return null;
  return {
    lat: drone.position.lat,
    lng: drone.position.lng,
    altM: drone.camera.altM,
    headingDeg: drone.camera.headingDeg,
    gimbalPitchDeg: drone.camera.gimbalPitchDeg,
    gimbalYawDeg: drone.camera.gimbalYawDeg,
    fovHDeg: drone.camera.fovHDeg,
    fovVDeg: drone.camera.fovVDeg,
    zoom: drone.camera.zoom,
  };
}

export function groundPointFromImage(drone: DroneState, x: number, y: number): LatLng | null {
  const pose = poseFromDrone(drone);
  if (!pose || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return imagePointToGround(pose, x, y);
}

export function formatClock(ms: number, withSeconds = true): string {
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  if (!withSeconds) return `${hours}:${minutes}`;
  return `${hours}:${minutes}:${String(date.getSeconds()).padStart(2, '0')}`;
}

export function lookingAtPlace(
  features: readonly SiteFeature[],
  lat: number,
  lng: number,
): string | undefined {
  const inside = features.filter((feature) => containsPoint(feature, lat, lng));
  const chosen =
    inside.sort((a, b) => polygonArea(a) - polygonArea(b))[0] ?? nearestFeature(features, lat, lng);
  if (!chosen) return undefined;
  const label = chosen.properties.label;
  return chosen.properties.category === 'building' ? `roof of ${label}` : label;
}

export function snapshotCaption(input: {
  droneName: string;
  streamKind: string;
  capturedAt: number;
  place?: string;
}): string {
  const stream =
    input.streamKind === 'thermal'
      ? 'thermal'
      : input.streamKind === 'rgb'
        ? 'rgb'
        : input.streamKind;
  const looking = input.place ? `, looking at ${input.place}` : '';
  return `${input.droneName} ${stream}, ${formatClock(input.capturedAt)}${looking}`;
}

export function detectionLabel(input: {
  label: string;
  streamId: string;
  confidence: number;
  place?: string;
}): string {
  const stream =
    input.streamId === 'thermal' ? 'thermal' : input.streamId === 'rgb' ? 'rgb' : input.streamId;
  const name = input.label.slice(0, 1).toUpperCase() + input.label.slice(1);
  const where = input.place ? ` — ${input.place}` : '';
  return `${name} (${stream}, ${Math.round(input.confidence * 100)}%)${where}`;
}

export function boxPercents(
  bbox: { x: number; y: number; width: number; height: number },
  frameWidth = 640,
  frameHeight = 360,
): { left: string; top: string; width: string; height: string } {
  const normalized = bbox.x <= 1 && bbox.y <= 1 && bbox.width <= 1 && bbox.height <= 1;
  const x = normalized ? bbox.x : bbox.x / frameWidth;
  const y = normalized ? bbox.y : bbox.y / frameHeight;
  const width = normalized ? bbox.width : bbox.width / frameWidth;
  const height = normalized ? bbox.height : bbox.height / frameHeight;
  return {
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${width * 100}%`,
    height: `${height * 100}%`,
  };
}

export function gatePoint(
  features: readonly SiteFeature[],
  fallback?: LatLng | null,
): GatePoint | null {
  const named = features.find((feature) => /gate|staging/i.test(feature.properties.label));
  const point = named ? featureAnchor(named) : undefined;
  if (point && named) return { ...point, label: named.properties.label };
  if (!fallback) return null;
  return { lat: fallback.lat, lng: fallback.lng, label: 'gate' };
}

export function directionsFromGate(
  point: LatLng,
  gate: GatePoint,
  annotations: readonly Annotation[],
): string {
  const meters = Math.round(haversineMeters(gate, point));
  const bearing = Math.round(bearingDeg(gate, point));
  const route = nearestAccessRoute(point, annotations);
  const routeText = route ? ` Nearest route: ${route}.` : '';
  return `${meters} m, bearing ${bearing}° from ${gate.label}.${routeText}`;
}

function containsPoint(feature: SiteFeature, lat: number, lng: number): boolean {
  if (feature.geometry.type !== 'Polygon') return false;
  return pointInPolygon({ lat, lng }, feature.geometry as PolygonGeometry);
}

function polygonArea(feature: SiteFeature): number {
  if (feature.geometry.type !== 'Polygon') return Number.POSITIVE_INFINITY;
  const ring = feature.geometry.coordinates[0] ?? [];
  let area = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index];
    const next = ring[(index + 1) % ring.length];
    if (!current || !next) continue;
    area += current[0] * next[1] - next[0] * current[1];
  }
  return Math.abs(area / 2);
}

function nearestFeature(
  features: readonly SiteFeature[],
  lat: number,
  lng: number,
): SiteFeature | undefined {
  let best: SiteFeature | undefined;
  let bestMeters = Number.POSITIVE_INFINITY;
  for (const feature of features) {
    const anchor = featureAnchor(feature);
    if (!anchor) continue;
    const meters = haversineMeters({ lat, lng }, anchor);
    if (meters < bestMeters) {
      best = feature;
      bestMeters = meters;
    }
  }
  return best;
}

function featureAnchor(feature: SiteFeature): LatLng | undefined {
  if (feature.geometry.type === 'Point') {
    return { lng: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1] };
  }
  if (feature.geometry.type === 'LineString') {
    const mid = feature.geometry.coordinates[Math.floor(feature.geometry.coordinates.length / 2)];
    return mid ? { lng: mid[0], lat: mid[1] } : undefined;
  }
  const ring = feature.geometry.coordinates[0];
  if (!ring || ring.length === 0) return undefined;
  let lng = 0;
  let lat = 0;
  const count = Math.max(1, ring.length - 1);
  for (let index = 0; index < count; index += 1) {
    lng += ring[index]![0];
    lat += ring[index]![1];
  }
  return { lng: lng / count, lat: lat / count };
}

function nearestAccessRoute(point: LatLng, annotations: readonly Annotation[]): string | undefined {
  let best: Annotation | undefined;
  let bestMeters = Number.POSITIVE_INFINITY;
  for (const annotation of annotations) {
    if (annotation.category !== 'access_route' || annotation.status !== 'active') continue;
    if (annotation.geometry.type !== 'LineString') continue;
    for (const coordinate of annotation.geometry.coordinates) {
      const meters = haversineMeters(point, { lng: coordinate[0], lat: coordinate[1] });
      if (meters < bestMeters) {
        best = annotation;
        bestMeters = meters;
      }
    }
  }
  return best?.label;
}

export function footprintForShare(drone: DroneState): LatLng[] | undefined {
  const pose = poseFromDrone(drone);
  if (!pose) return undefined;
  return cameraFootprint(pose) ?? undefined;
}
