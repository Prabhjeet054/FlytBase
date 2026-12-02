import { cameraFootprint } from '../geo/footprint.js';
import { computeFreshness } from '../freshness/computeFreshness.js';
import { haversineMeters, pointInPolygon } from '../geo.js';
import type { PolygonGeometry } from '../schemas/geometry.js';
import type { Message } from '../schemas/message.js';
import type { LatLng, Uuid } from '../schemas/primitives.js';
import type { AnnotationState, DroneState, IncidentState, ParticipantState } from './types.js';

function annotationContainsPoint(annotation: AnnotationState, lat: number, lng: number): boolean {
  if (annotation.kind === 'polygon' && annotation.geometry.type === 'Polygon') {
    return pointInPolygon({ lat, lng }, annotation.geometry);
  }
  if (
    annotation.kind === 'circle' &&
    annotation.geometry.type === 'Point' &&
    annotation.style?.radiusM !== undefined
  ) {
    const [centerLng, centerLat] = annotation.geometry.coordinates;
    if (centerLng === undefined || centerLat === undefined) {
      return false;
    }
    return (
      haversineMeters({ lat, lng }, { lat: centerLat, lng: centerLng }) <= annotation.style.radiusM
    );
  }
  return false;
}

function isMessageForParticipant(
  state: IncidentState,
  message: Message,
  participant: ParticipantState,
): boolean {
  switch (message.audience.type) {
    case 'all':
      return true;
    case 'direct':
      return message.audience.participantIds.includes(participant.id);
    case 'group':
      return participant.team === message.audience.groupId;
    case 'area': {
      const zone = state.annotations[message.audience.annotationId];
      if (!zone || zone.status !== 'active' || !participant.position) {
        return false;
      }
      return annotationContainsPoint(zone, participant.position.lat, participant.position.lng);
    }
  }
}

export function activeZones(state: IncidentState): AnnotationState[] {
  return Object.values(state.annotations).filter(
    (annotation) =>
      annotation.status === 'active' &&
      (annotation.kind === 'polygon' || annotation.kind === 'circle'),
  );
}

export function zonesContaining(state: IncidentState, lat: number, lng: number): AnnotationState[] {
  return activeZones(state).filter((zone) => annotationContainsPoint(zone, lat, lng));
}

export function participantsByTeam(state: IncidentState): Record<string, ParticipantState[]> {
  const grouped: Record<string, ParticipantState[]> = {};
  for (const teamName of Object.keys(state.teams)) {
    grouped[teamName] = [];
  }
  for (const participant of Object.values(state.participants)) {
    if (participant.leftAt !== undefined || participant.team === undefined) {
      continue;
    }
    (grouped[participant.team] ??= []).push(participant);
  }
  return grouped;
}

export function footprintForDrone(drone: DroneState): LatLng[] | null {
  if (!drone.position || !drone.camera || drone.camera.altM <= 0) return null;
  return cameraFootprint({
    lat: drone.position.lat,
    lng: drone.position.lng,
    altM: drone.camera.altM,
    headingDeg: drone.position.headingDeg ?? drone.camera.headingDeg,
    gimbalPitchDeg: drone.camera.gimbalPitchDeg,
    gimbalYawDeg: drone.camera.gimbalYawDeg,
    fovHDeg: drone.camera.fovHDeg,
    fovVDeg: drone.camera.fovVDeg,
    zoom: drone.camera.zoom,
  });
}

function footprintPolygon(corners: readonly LatLng[]): PolygonGeometry {
  const ring = corners.map((corner) => [corner.lng, corner.lat] as [number, number]);
  const first = ring[0];
  if (first) ring.push(first);
  return { type: 'Polygon', coordinates: [ring] };
}

function cameraIsCurrent(drone: DroneState, now: number): boolean {
  const sample = drone.camera ?? drone.position;
  const freshness = computeFreshness({
    kind: 'droneTelemetry',
    capturedAt: sample?.capturedAt,
    receivedAt: sample?.receivedAt,
    now,
    sourceConnected: drone.attached && drone.status !== 'disconnected' && drone.status !== 'offline',
    exists: Boolean(drone.camera && drone.position && drone.attached),
  });
  return freshness.state === 'live' || freshness.state === 'delayed';
}

/** Drones whose live or delayed camera footprint contains the point. */
export function dronesSeeingPoint(
  state: IncidentState,
  lat: number,
  lng: number,
  now: number = Date.now(),
): DroneState[] {
  return Object.values(state.drones).filter((drone) => {
    if (!cameraIsCurrent(drone, now)) return false;
    const corners = footprintForDrone(drone);
    if (!corners) return false;
    return pointInPolygon({ lat, lng }, footprintPolygon(corners));
  });
}

export function unreadFor(state: IncidentState, participantId: Uuid): Message[] {
  const participant = state.participants[participantId];
  if (!participant || participant.leftAt !== undefined) {
    return [];
  }
  const messageReceipts = state.receipts;
  return Object.values(state.messages)
    .filter((message) => {
      if (message.from === participantId) return false;
      if (!isMessageForParticipant(state, message, participant)) return false;
      const receipt = messageReceipts[message.id]?.[participantId];
      return receipt?.readAt === undefined && receipt?.ackedAt === undefined;
    })
    .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
}

export function pendingAcks(state: IncidentState, messageId: Uuid): ParticipantState[] {
  const message = state.messages[messageId];
  if (!message || !message.requiresAck) {
    return [];
  }
  const receipts = state.receipts[messageId];
  return Object.values(state.participants).filter((participant) => {
    if (participant.leftAt !== undefined) return false;
    if (participant.id === message.from) return false;
    if (!isMessageForParticipant(state, message, participant)) return false;
    return receipts?.[participant.id]?.ackedAt === undefined;
  });
}
