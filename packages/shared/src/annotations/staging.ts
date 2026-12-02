import { bearingDeg, haversineMeters, pointInPolygon } from '../geo.js';
import type { LatLng } from '../schemas/primitives.js';
import type { AnnotationState, DroneState } from '../state/types.js';
import { lineSide, ringAreaM2 } from './geofence.js';

/** Smoke plume estimate: a cone downwind of the incident area (FR-2.4). */
export const PLUME = { widthDeg: 30, lengthM: 800 } as const;

export interface WindReading {
  speedMps: number;
  /** Where the wind blows from, degrees clockwise from north. */
  fromDeg: number;
  source: 'drone' | 'manual';
  /** Drone name, or the participant who set it. */
  sourceLabel?: string;
  capturedAt: number;
}

export function normalizeBearing(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** The smallest angle between two bearings, 0–180. */
export function angleBetween(a: number, b: number): number {
  const diff = Math.abs(normalizeBearing(a) - normalizeBearing(b));
  return diff > 180 ? 360 - diff : diff;
}

/** The bearing smoke travels: opposite to where the wind comes from. */
export function downwindDeg(wind: Pick<WindReading, 'fromDeg'>): number {
  return normalizeBearing(wind.fromDeg + 180);
}

/** A point `distanceM` from `origin` along `bearing` (small distances). */
export function destination(origin: LatLng, bearing: number, distanceM: number): LatLng {
  const rad = (bearing * Math.PI) / 180;
  const north = Math.cos(rad) * distanceM;
  const east = Math.sin(rad) * distanceM;
  return {
    lat: origin.lat + north / 111_320,
    lng: origin.lng + east / (111_320 * Math.cos((origin.lat * Math.PI) / 180)),
  };
}

/** Plume cone polygon: apex at the incident centre, opening downwind. */
export function plumeCone(
  centre: LatLng,
  wind: Pick<WindReading, 'fromDeg'>,
  options: { widthDeg?: number; lengthM?: number; steps?: number } = {},
): number[][] {
  const width = options.widthDeg ?? PLUME.widthDeg;
  const length = options.lengthM ?? PLUME.lengthM;
  const steps = options.steps ?? 12;
  const axis = downwindDeg(wind);
  const ring: number[][] = [[centre.lng, centre.lat]];
  for (let step = 0; step <= steps; step += 1) {
    const bearing = axis - width / 2 + (width * step) / steps;
    const point = destination(centre, bearing, length);
    ring.push([point.lng, point.lat]);
  }
  ring.push([centre.lng, centre.lat]);
  return ring;
}

export function insidePlume(
  point: LatLng,
  centre: LatLng,
  wind: Pick<WindReading, 'fromDeg'>,
  options: { widthDeg?: number; lengthM?: number } = {},
): boolean {
  const width = options.widthDeg ?? PLUME.widthDeg;
  const length = options.lengthM ?? PLUME.lengthM;
  const distance = haversineMeters(centre, point);
  if (distance > length || distance === 0) return distance === 0;
  return angleBetween(bearingDeg(centre, point), downwindDeg(wind)) <= width / 2;
}

/**
 * Upwind means the candidate lies on the side the wind comes from: the angle
 * between "incident centre → candidate" and the wind's from-direction is under 90°.
 */
export function upwindCheck(
  candidate: LatLng,
  centre: LatLng,
  wind: Pick<WindReading, 'fromDeg'>,
): { upwind: boolean; angleDeg: number } {
  const angleDeg = angleBetween(bearingDeg(centre, candidate), wind.fromDeg);
  return { upwind: angleDeg < 90, angleDeg };
}

/** Centre of a ring (vertex average; fine for drawn incident areas). */
export function ringCentre(ring: ReadonlyArray<readonly number[]>): LatLng {
  const points = ring.length > 1 ? ring.slice(0, -1) : ring;
  return {
    lng: points.reduce((sum, point) => sum + (point[0] ?? 0), 0) / Math.max(1, points.length),
    lat: points.reduce((sum, point) => sum + (point[1] ?? 0), 0) / Math.max(1, points.length),
  };
}

/** Metres from a point to the area's edge; 0 when inside. */
export function distanceToAreaEdge(point: LatLng, ring: ReadonlyArray<readonly number[]>): number {
  if (pointInPolygon(point, { type: 'Polygon', coordinates: [ring.map((p) => [p[0] ?? 0, p[1] ?? 0])] })) {
    return 0;
  }
  return lineSide(ring, point).distanceM;
}

export interface RoadLike {
  label: string;
  coordinates: ReadonlyArray<readonly number[]>;
}

export function nearestRoad(
  point: LatLng,
  roads: readonly RoadLike[],
): { label: string; distanceM: number } | null {
  let best: { label: string; distanceM: number } | null = null;
  for (const road of roads) {
    if (road.coordinates.length < 2) continue;
    const distanceM = lineSide(road.coordinates, point).distanceM;
    if (!best || distanceM < best.distanceM) best = { label: road.label, distanceM };
  }
  return best;
}

export interface StagingAssessment {
  upwind: boolean;
  angleDeg: number;
  inPlume: boolean;
  edgeDistanceM: number;
  road: { label: string; distanceM: number } | null;
}

export function assessStaging(input: {
  candidate: LatLng;
  areaRing: ReadonlyArray<readonly number[]>;
  wind: Pick<WindReading, 'fromDeg'> | null;
  roads: readonly RoadLike[];
}): StagingAssessment {
  const centre = ringCentre(input.areaRing);
  const upwind = input.wind ? upwindCheck(input.candidate, centre, input.wind) : null;
  return {
    upwind: upwind?.upwind ?? false,
    angleDeg: upwind?.angleDeg ?? Number.NaN,
    inPlume: input.wind ? insidePlume(input.candidate, centre, input.wind) : false,
    edgeDistanceM: distanceToAreaEdge(input.candidate, input.areaRing),
    road: nearestRoad(input.candidate, input.roads),
  };
}

const WIND_SPEED_KEY = /^wind[_-]?(speed[_-]?)?(mps|ms|m_s)$|^wind[_-]?speed$/i;
const WIND_DIR_KEY = /^wind[_-]?(dir|direction|from)[_-]?(deg|degrees)?$/i;

/** Wind from a drone's open telemetry fields (wind_mps / wind_dir_deg and the like). */
export function droneWind(drone: DroneState): WindReading | null {
  let speed: { value: number; capturedAt: number } | null = null;
  let direction: { value: number; capturedAt: number } | null = null;
  for (const [key, field] of Object.entries(drone.telemetry)) {
    if (typeof field.value !== 'number' || !Number.isFinite(field.value)) continue;
    if (WIND_SPEED_KEY.test(key)) speed = { value: field.value, capturedAt: field.capturedAt };
    else if (WIND_DIR_KEY.test(key)) direction = { value: field.value, capturedAt: field.capturedAt };
  }
  if (!speed || !direction) return null;
  return {
    speedMps: speed.value,
    fromDeg: normalizeBearing(direction.value),
    source: 'drone',
    sourceLabel: drone.name,
    capturedAt: Math.min(speed.capturedAt, direction.capturedAt),
  };
}

/** The freshest wind: any attached drone that reports it, or command's manual entry. */
export function currentWind(input: {
  drones: Record<string, DroneState>;
  manual?: { speedMps: number; fromDeg: number; setAt: number } | undefined;
  manualSetByName?: string;
}): WindReading | null {
  const readings: WindReading[] = Object.values(input.drones)
    .filter((drone) => drone.attached)
    .flatMap((drone) => {
      const reading = droneWind(drone);
      return reading ? [reading] : [];
    });
  if (input.manual) {
    readings.push({
      speedMps: input.manual.speedMps,
      fromDeg: input.manual.fromDeg,
      source: 'manual',
      ...(input.manualSetByName ? { sourceLabel: input.manualSetByName } : {}),
      capturedAt: input.manual.setAt,
    });
  }
  readings.sort((left, right) => right.capturedAt - left.capturedAt);
  return readings[0] ?? null;
}

/** "area grew 30% in 20 min" from the incident area's versions (oldest first). */
export function areaGrowth(
  versions: readonly AnnotationState[],
  windowMs = 20 * 60_000,
): { percent: number; minutes: number } | null {
  const areas = versions
    .filter((version) => version.geometry.type === 'Polygon')
    .map((version) => ({
      at: version.createdAt,
      area: ringAreaM2(version.geometry.type === 'Polygon' ? (version.geometry.coordinates[0] ?? []) : []),
    }));
  const latest = areas[areas.length - 1];
  if (!latest || areas.length < 2) return null;
  const earlier = [...areas].reverse().find((item) => latest.at - item.at >= windowMs) ?? areas[0]!;
  if (earlier === latest || earlier.area <= 0) return null;
  return {
    percent: Math.round(((latest.area - earlier.area) / earlier.area) * 100),
    minutes: Math.max(1, Math.round((latest.at - earlier.at) / 60_000)),
  };
}

/** Grow an area to include a point: the convex hull of the ring plus the point (with margin). */
export function areaIncluding(
  ring: ReadonlyArray<readonly number[]>,
  point: LatLng,
  marginM = 15,
): number[][] {
  const extra = [0, 90, 180, 270].map((bearing) => destination(point, bearing, marginM));
  const points = [
    ...ring.slice(0, -1).map((p) => [p[0] ?? 0, p[1] ?? 0] as [number, number]),
    ...extra.map((p) => [p.lng, p.lat] as [number, number]),
  ];
  const hull = convexHull(points);
  return [...hull, hull[0]!];
}

function convexHull(points: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: Array<[number, number]> = [];
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Hotspot detections outside the active incident area, newest first. */
export function hotspotsOutsideArea(
  drones: Record<string, DroneState>,
  area: AnnotationState | undefined,
  since: number,
): Array<{ droneId: string; droneName: string; lat: number; lng: number; seq: number; at: number }> {
  if (!area || area.geometry.type !== 'Polygon') return [];
  const geometry = area.geometry;
  return Object.values(drones)
    .flatMap((drone) =>
      drone.warnings
        .filter(
          (warning) =>
            warning.name === 'detection' &&
            warning.detection?.label === 'hotspot' &&
            warning.recordedAt >= since,
        )
        .map((warning) => ({
          droneId: drone.id,
          droneName: drone.name,
          lat: warning.detection!.lat,
          lng: warning.detection!.lng,
          seq: warning.seq,
          at: warning.recordedAt,
        })),
    )
    .filter((hotspot) => !pointInPolygon(hotspot, geometry))
    .sort((left, right) => right.at - left.at);
}
