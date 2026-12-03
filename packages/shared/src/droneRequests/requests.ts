import { pointInPolygon } from '../geo.js';
import { annotationCentre } from '../annotations/centre.js';
import type {
  DroneRequest,
  DroneRequestTarget,
  DroneSuggestionReason,
} from '../schemas/drone-request.js';
import { footprintForDrone, footprintPolygon } from '../state/selectors.js';
import type { DroneState, IncidentState } from '../state/types.js';

/** Who works the drone queue: the incident owner, a commander and the console operator. */
export const DRONE_TEAM_ROLES = ['owner', 'commander', 'operator'] as const;
/** A drone below this battery level is not suggested. */
export const MIN_SUGGEST_BATTERY_PCT = 30;
/** A followed crew out of the footprint this long counts as lost. */
export const FOLLOW_LOST_AFTER_MS = 20_000;

export const DRONE_REQUEST_KIND_LABELS: Record<DroneRequest['kind'], string> = {
  look_at: 'Look here',
  follow: 'Stay on us',
  revisit_detection: 'Show me this again',
  other: 'Other',
};

export function isDroneTeamRole(role: string | undefined): boolean {
  return (DRONE_TEAM_ROLES as readonly string[]).includes(role ?? '');
}

export interface LatLngPoint {
  lat: number;
  lng: number;
}

/** Where a target is right now: a point, a zone's centre, or the live positions of the people followed. */
export function requestTargetPoints(
  state: IncidentState,
  target: DroneRequestTarget,
): LatLngPoint[] {
  if ('lat' in target) return [{ lat: target.lat, lng: target.lng }];
  if ('annotationId' in target) {
    const annotation = state.annotations[target.annotationId];
    return annotation ? [annotationCentre(annotation)] : [];
  }
  const people =
    'participantId' in target
      ? [state.participants[target.participantId]]
      : Object.values(state.participants).filter(
          (participant) => participant.team === target.team && participant.leftAt === undefined,
        );
  return people.flatMap((participant) =>
    participant?.position ? [{ lat: participant.position.lat, lng: participant.position.lng }] : [],
  );
}

/** A short name for the target: "Crew 2", "Ana Crew", "Z-1 Vapour cloud", or coordinates. */
export function requestTargetLabel(
  state: IncidentState,
  request: Pick<DroneRequest, 'target' | 'targetLabel'>,
): string {
  if (request.targetLabel) return request.targetLabel;
  const { target } = request;
  if ('team' in target) return target.team;
  if ('participantId' in target)
    return state.participants[target.participantId]?.displayName ?? 'a responder';
  if ('annotationId' in target) {
    const annotation = state.annotations[target.annotationId];
    return annotation
      ? [annotation.callsign, annotation.label].filter(Boolean).join(' ')
      : 'a marked place';
  }
  return `${target.lat.toFixed(5)}, ${target.lng.toFixed(5)}`;
}

export function droneBatteryPct(drone: DroneState): number | null {
  for (const [key, field] of Object.entries(drone.telemetry)) {
    if (/battery/i.test(key) && typeof field.value === 'number') return field.value;
  }
  return null;
}

/**
 * How recent a drone's last report must be for requests. Telemetry reaches the
 * event log a little behind the map, and a request is not a safety display, so
 * this is looser than the freshness badges.
 */
export const REQUEST_TELEMETRY_MAX_AGE_MS = 15_000;

function recent(
  sample: { receivedAt?: number; capturedAt: number } | undefined,
  now: number,
): boolean {
  if (!sample) return false;
  return now - (sample.receivedAt ?? sample.capturedAt) <= REQUEST_TELEMETRY_MAX_AGE_MS;
}

/** Attached, connected and reporting its position recently. */
export function droneIsLive(drone: DroneState, now: number): boolean {
  return (
    drone.attached &&
    drone.status !== 'disconnected' &&
    drone.status !== 'offline' &&
    recent(drone.position, now)
  );
}

/** Drones whose recent camera footprint contains the point. */
export function dronesViewingPoint(
  state: IncidentState,
  point: LatLngPoint,
  now: number,
): DroneState[] {
  return Object.values(state.drones).filter((drone) => {
    if (!droneIsLive(drone, now) || !recent(drone.camera, now)) return false;
    const corners = footprintForDrone(drone);
    return corners ? pointInPolygon(point, footprintPolygon(corners)) : false;
  });
}

function distanceM(a: LatLngPoint, b: LatLngPoint): number {
  const north = (b.lat - a.lat) * 111_320;
  const east = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(north, east);
}

/** True when every known point of the target is inside the drone's current footprint. */
export function droneCoversTarget(
  state: IncidentState,
  droneId: string,
  target: DroneRequestTarget,
  now: number,
): boolean {
  const points = requestTargetPoints(state, target);
  if (points.length === 0) return false;
  return points.every((point) =>
    dronesViewingPoint(state, point, now).some((drone) => drone.id === droneId),
  );
}

/**
 * The drone the system suggests (§6.5 "Two drones, one question"): one that
 * already sees the target, else the closest live drone with more than 30%
 * battery, else none. The requester never has to choose.
 */
export function suggestDrone(
  state: IncidentState,
  target: DroneRequestTarget,
  now: number,
): { droneId?: string; reason: DroneSuggestionReason } {
  const points = requestTargetPoints(state, target);
  const first = points[0];
  if (!first) return { reason: 'none' };
  const seeing = dronesViewingPoint(state, first, now);
  if (seeing[0]) return { droneId: seeing[0].id, reason: 'sees_target' };
  const candidates = Object.values(state.drones)
    .filter((drone) => droneIsLive(drone, now))
    .filter((drone) => {
      const battery = droneBatteryPct(drone);
      return battery === null || battery > MIN_SUGGEST_BATTERY_PCT;
    })
    .map((drone) => ({ drone, distance: distanceM(drone.position!, first) }))
    .sort((left, right) => left.distance - right.distance);
  return candidates[0]
    ? { droneId: candidates[0].drone.id, reason: 'closest' }
    : { reason: 'none' };
}

export function requestIsActive(request: DroneRequest): boolean {
  return (
    request.status === 'open' || request.status === 'accepted' || request.status === 'in_progress'
  );
}

/** The operator queue: active requests, urgent first, then oldest first. */
export function droneRequestQueue(requests: readonly DroneRequest[]): DroneRequest[] {
  return requests
    .filter(requestIsActive)
    .sort(
      (left, right) =>
        Number(right.urgency === 'urgent') - Number(left.urgency === 'urgent') ||
        left.timestamps.createdAt - right.timestamps.createdAt,
    );
}

/** The requester's view of where a request stands. */
export function droneRequestStatusText(state: IncidentState, request: DroneRequest): string {
  const drone = request.assignedDroneId
    ? (state.drones[request.assignedDroneId]?.name ?? 'a drone')
    : undefined;
  const handler = request.handledBy
    ? (state.participants[request.handledBy]?.displayName ?? 'the drone team')
    : 'the drone team';
  switch (request.status) {
    case 'open':
      return 'Sent';
    case 'accepted':
      return `Accepted by ${handler}${drone ? ` (${drone})` : ''}`;
    case 'in_progress':
      if (request.kind === 'follow' && request.coverage === 'lost')
        return `${drone ?? 'The drone'} lost ${requestTargetLabel(state, request)}`;
      return request.kind === 'follow'
        ? `${drone ?? 'A drone'} is watching ${requestTargetLabel(state, request)}`
        : 'In progress';
    case 'done':
      return 'Done';
    case 'declined':
      return `Declined${request.declineReason ? `: ${request.declineReason}` : ''}`;
  }
}

/** People a request concerns: the requester, anyone followed, and (for follows) the people in command. */
export function droneRequestInvolves(
  state: IncidentState,
  request: DroneRequest,
  participantId: string,
): boolean {
  if (request.requestedBy === participantId) return true;
  const { target } = request;
  if ('participantId' in target && target.participantId === participantId) return true;
  const participant = state.participants[participantId];
  if ('team' in target && participant?.team === target.team) return true;
  if (
    request.kind === 'follow' &&
    participant &&
    (participant.role === 'owner' || participant.role === 'commander')
  )
    return true;
  return false;
}
