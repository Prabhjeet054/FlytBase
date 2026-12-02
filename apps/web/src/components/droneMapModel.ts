import {
  formatAge,
  footprintForDrone,
  type DroneState,
  type FreshnessState,
  type LatLng,
} from '@lir/shared';
import type { DroneTrailPoint } from '../realtime/store';

export interface DroneMapPosition {
  id: string;
  name: string;
  lat: number;
  lng: number;
  headingDeg?: number;
  altM?: number;
  capturedAt?: number;
  receivedAt?: number;
  cameraCapturedAt?: number;
  cameraReceivedAt?: number;
  sourceConnected?: boolean;
  freshness?: FreshnessState;
  ageMs?: number | null;
  isLastKnown?: boolean;
  color?: string;
  trail?: DroneTrailPoint[];
  footprint?: LatLng[] | null;
}

export const TRAIL_WINDOW_MS = 120_000;

const DRONE_COLORS = ['#38bdf8', '#f59e0b', '#a3e635', '#f472b6', '#c084fc', '#2dd4bf'];

export function droneColor(droneId: string): string {
  let hash = 0;
  for (let index = 0; index < droneId.length; index += 1) {
    hash = (hash * 33 + droneId.charCodeAt(index)) >>> 0;
  }
  return DRONE_COLORS[hash % DRONE_COLORS.length] ?? DRONE_COLORS[0];
}

export function altitudeLabel(altM: number | undefined): string {
  if (altM === undefined || !Number.isFinite(altM)) return '—';
  return `${Math.round(altM)} m`;
}

export function ringCentre(corners: readonly LatLng[]): LatLng {
  const lat = corners.reduce((sum, corner) => sum + corner.lat, 0) / corners.length;
  const lng = corners.reduce((sum, corner) => sum + corner.lng, 0) / corners.length;
  return { lat, lng };
}

export function recentTrail(
  points: readonly DroneTrailPoint[] | undefined,
  now: number,
): DroneTrailPoint[] {
  if (!points) return [];
  const cutoff = now - TRAIL_WINDOW_MS;
  return points.filter((point) => point.capturedAt >= cutoff);
}

export function seenNowLabel(drones: readonly Pick<DroneState, 'name' | 'camera'>[]): string {
  if (drones.length === 0) return 'No drone sees this now';
  const names = drones.map((drone) =>
    drone.camera?.streamKind ? `${drone.name} (${drone.camera.streamKind})` : drone.name,
  );
  return `Seen now by: ${names.join(', ')}`;
}

export function watchingAreaLabel(drones: readonly { name: string }[]): string | null {
  const first = drones[0];
  if (!first) return null;
  if (drones.length === 1) return `${first.name} is watching your area`;
  return `${first.name} and ${drones.length - 1} more are watching your area`;
}

/** "Drone 1" follows attached-drone id order, so the same aircraft keeps its number. */
export function droneOrdinalName(droneId: string, attachedIds: readonly string[]): string {
  const index = [...attachedIds].sort().indexOf(droneId);
  return `Drone ${index + 1}`;
}

export function lastViewLabel(ageMs: number): string {
  return `last view ${formatAge(ageMs)} ago`;
}

export function footprintForMap(drone: DroneState): LatLng[] | null {
  return footprintForDrone(drone);
}
