import type { IncidentEvent, IncidentEventType } from './schemas/incident-event.js';

/**
 * Bandwidth shed order from ARCHITECTURE.md. Lower bands stay when the link is short.
 * A message.sent event is P0 when its priority is urgent, and P1 otherwise.
 * Live video frames (drone.stream.state) are P5.
 */
export enum Priority {
  P0 = 'P0',
  P1 = 'P1',
  P2 = 'P2',
  P3 = 'P3',
  P4 = 'P4',
  P5 = 'P5',
}

export const priorityByEventType = {
  'incident.ended': Priority.P0,
  'receipt.updated': Priority.P0,
  'incident.created': Priority.P1,
  'incident.updated': Priority.P1,
  'ownership.transferred': Priority.P1,
  'invite.created': Priority.P1,
  'invite.revoked': Priority.P1,
  'participant.joined': Priority.P1,
  'participant.left': Priority.P1,
  'participant.connected': Priority.P1,
  'participant.disconnected': Priority.P1,
  'participant.updated': Priority.P1,
  'annotation.created': Priority.P1,
  'annotation.updated': Priority.P1,
  'annotation.removed': Priority.P1,
  'message.sent': Priority.P1,
  'alert.raised': Priority.P1,
  'alert.resolved': Priority.P1,
  'drone_request.created': Priority.P1,
  'drone_request.updated': Priority.P1,
  'live_share.started': Priority.P1,
  'live_share.stopped': Priority.P1,
  'live_share.requested': Priority.P1,
  'live_share.declined': Priority.P1,
  'group.created': Priority.P1,
  'message.escalated': Priority.P0,
  'bookmark.added': Priority.P1,
  'handover.note': Priority.P1,
  'position.sampled': Priority.P2,
  'drone.registered': Priority.P3,
  'drone.removed': Priority.P3,
  'drone.telemetry.sampled': Priority.P3,
  'drone.event': Priority.P3,
  'media.shared': Priority.P4,
  'drone.stream.state': Priority.P5,
} as const satisfies Record<IncidentEventType, Priority>;

export function priorityOf(event: IncidentEventType | IncidentEvent): Priority {
  if (typeof event !== 'string') {
    if (event.type === 'message.sent' && event.payload.priority === 'urgent') {
      return Priority.P0;
    }
    // A new or changed no-go zone must reach everyone before anything else.
    if (
      (event.type === 'annotation.created' || event.type === 'annotation.updated') &&
      event.payload.category === 'no_go'
    ) {
      return Priority.P0;
    }
    return priorityByEventType[event.type];
  }
  return priorityByEventType[event];
}
