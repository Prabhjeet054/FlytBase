import { haversineMeters, pointInPolygon } from '../geo.js';
import type { Message } from '../schemas/message.js';
import type { Uuid } from '../schemas/primitives.js';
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

export function dronesSeeingPoint(state: IncidentState, lat: number, lng: number): DroneState[] {
  void state;
  void lat;
  void lng;
  return [];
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
