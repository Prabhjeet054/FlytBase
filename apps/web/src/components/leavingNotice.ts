import {
  dronesSeeingPoint,
  footprintForDrone,
  haversineMeters,
  pointInPolygon,
  type DroneState,
  type IncidentState,
  type LatLng,
} from '@lir/shared';
import { droneOrdinalName } from './droneMapModel';
import { formatClock } from './liveViewModel';

export interface LeavingNotice {
  droneId: string;
  kind: 'returning' | 'left';
  text: string;
  suggestion?: string;
}

const RETURN_WINDOW_MS = 120_000;

export function leavingNotices(input: {
  state: IncidentState;
  viewer?: LatLng | null;
  viewedDroneId?: string | null;
  now: number;
}): LeavingNotice[] {
  const attachedIds = Object.values(input.state.drones)
    .filter((drone) => drone.attached)
    .map((drone) => drone.id);
  const seeing = input.viewer
    ? new Set(
        dronesSeeingPoint(input.state, input.viewer.lat, input.viewer.lng, input.now).map(
          (drone) => drone.id,
        ),
      )
    : new Set<string>();
  const notices: LeavingNotice[] = [];
  for (const drone of Object.values(input.state.drones)) {
    const covers =
      input.viewer !== null &&
      input.viewer !== undefined &&
      viewerStillReliesOn(drone, input.viewer);
    const audience = drone.id === input.viewedDroneId || seeing.has(drone.id) || covers;
    if (!audience) continue;
    const notice = noticeForDrone(drone, attachedIds, input.state, input.viewer, input.now);
    if (notice) notices.push(notice);
  }
  return notices;
}

function noticeForDrone(
  drone: DroneState,
  attachedIds: string[],
  state: IncidentState,
  viewer: LatLng | null | undefined,
  now: number,
): LeavingNotice | null {
  const returning = [...drone.warnings]
    .reverse()
    .find((warning) => warning.name === 'battery_low' || warning.name === 'rth_started');
  const landed = drone.warnings.some((warning) => warning.name === 'landed');
  const name = displayDroneName(drone, attachedIds);
  if (landed) {
    const when =
      drone.camera?.capturedAt ?? drone.position?.capturedAt ?? returning?.occurredAt ?? now;
    return {
      droneId: drone.id,
      kind: 'left',
      text: `${name} has left — last view ${formatClock(when, false)}`,
      suggestion: coverSuggestion(drone.id, state, viewer, attachedIds, now),
    };
  }
  if (!returning) return null;
  return {
    droneId: drone.id,
    kind: 'returning',
    text: returnText(name, etaSeconds(drone, returning.occurredAt, now)),
  };
}

function returnText(name: string, seconds: number): string {
  const remaining = Math.max(0, Math.round(seconds));
  const amount =
    remaining >= 90 ? `~${Math.max(1, Math.round(remaining / 60))} min` : `~${remaining} s`;
  return `${name} returns to dock in ${amount} — view will be lost`;
}

function etaSeconds(drone: DroneState, occurredAt: number, now: number): number {
  const field = drone.telemetry.rth_eta_sec ?? drone.telemetry.rthEtaSec ?? drone.telemetry.eta_sec;
  const reported = field?.value;
  if (typeof reported === 'number' && Number.isFinite(reported)) return reported;
  return Math.max(0, RETURN_WINDOW_MS - (now - occurredAt)) / 1000;
}

function coverSuggestion(
  departedId: string,
  state: IncidentState,
  viewer: LatLng | null | undefined,
  attachedIds: string[],
  now: number,
): string | undefined {
  const others = Object.values(state.drones).filter(
    (drone) =>
      drone.id !== departedId &&
      drone.attached &&
      drone.status !== 'disconnected' &&
      drone.status !== 'offline',
  );
  const covering = viewer
    ? others.find((drone) =>
        dronesSeeingPoint(state, viewer.lat, viewer.lng, now).some((item) => item.id === drone.id),
      )
    : undefined;
  const chosen = covering ?? others[0];
  if (!chosen) return undefined;
  return `${displayDroneName(chosen, attachedIds)} can cover this area`;
}

function displayDroneName(drone: DroneState, attachedIds: readonly string[]): string {
  if (!attachedIds.includes(drone.id)) return drone.name;
  return droneOrdinalName(drone.id, attachedIds);
}

function viewerStillReliesOn(drone: DroneState, viewer: LatLng): boolean {
  if (footprintContains(drone, viewer.lat, viewer.lng)) return true;
  const leaving = drone.warnings.some(
    (warning) =>
      warning.name === 'battery_low' || warning.name === 'rth_started' || warning.name === 'landed',
  );
  if (!leaving || !drone.position) return false;
  return haversineMeters(viewer, { lat: drone.position.lat, lng: drone.position.lng }) <= 120;
}

function footprintContains(drone: DroneState, lat: number, lng: number): boolean {
  const corners = footprintForDrone(drone);
  if (!corners) return false;
  const ring = corners.map((corner) => [corner.lng, corner.lat] as [number, number]);
  const first = ring[0];
  if (first) ring.push(first);
  return pointInPolygon({ lat, lng }, { type: 'Polygon', coordinates: [ring] });
}
