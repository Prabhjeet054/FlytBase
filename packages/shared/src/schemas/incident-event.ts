import { z } from 'zod';
import {
  alertRaisedPayloadSchema,
  alertResolvedPayloadSchema,
  annotationCreatedPayloadSchema,
  annotationRemovedPayloadSchema,
  annotationUpdatedPayloadSchema,
  bookmarkAddedPayloadSchema,
  droneEventPayloadSchema,
  droneRegisteredPayloadSchema,
  droneRemovedPayloadSchema,
  droneRequestCreatedPayloadSchema,
  droneRequestUpdatedPayloadSchema,
  droneStreamStatePayloadSchema,
  droneTelemetrySampledPayloadSchema,
  handoverNotePayloadSchema,
  incidentCreatedPayloadSchema,
  incidentEndedPayloadSchema,
  incidentUpdatedPayloadSchema,
  inviteCreatedPayloadSchema,
  inviteRevokedPayloadSchema,
  liveShareStartedPayloadSchema,
  liveShareStoppedPayloadSchema,
  liveShareRequestedPayloadSchema,
  liveShareDeclinedPayloadSchema,
  groupCreatedPayloadSchema,
  messageEscalatedPayloadSchema,
  mediaSharedPayloadSchema,
  messageSentPayloadSchema,
  ownershipTransferredPayloadSchema,
  participantJoinedPayloadSchema,
  participantLeftPayloadSchema,
  participantPresencePayloadSchema,
  participantUpdatedPayloadSchema,
  positionSampledPayloadSchema,
  receiptUpdatedPayloadSchema,
} from './event-payloads.js';
import { timestampMsSchema, uuidSchema } from './primitives.js';

export const actorKindSchema = z.enum(['participant', 'drone', 'system', 'simulator']);

export const actorSchema = z.object({
  kind: actorKindSchema,
  id: z.string().min(1),
});

export const eventEnvelopeSchema = z.object({
  seq: z.number().int().nonnegative(),
  incidentId: uuidSchema,
  actor: actorSchema,
  occurredAt: timestampMsSchema,
  recordedAt: timestampMsSchema,
  prevHash: z.string(),
  hash: z.string().min(1),
});

function incidentEvent<const TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) {
  return eventEnvelopeSchema.extend({
    type: z.literal(type),
    payload,
  });
}

export const incidentCreatedEventSchema = incidentEvent(
  'incident.created',
  incidentCreatedPayloadSchema,
);
export const incidentUpdatedEventSchema = incidentEvent(
  'incident.updated',
  incidentUpdatedPayloadSchema,
);
export const incidentEndedEventSchema = incidentEvent('incident.ended', incidentEndedPayloadSchema);
export const ownershipTransferredEventSchema = incidentEvent(
  'ownership.transferred',
  ownershipTransferredPayloadSchema,
);
export const inviteCreatedEventSchema = incidentEvent('invite.created', inviteCreatedPayloadSchema);
export const inviteRevokedEventSchema = incidentEvent('invite.revoked', inviteRevokedPayloadSchema);
export const participantJoinedEventSchema = incidentEvent(
  'participant.joined',
  participantJoinedPayloadSchema,
);
export const participantLeftEventSchema = incidentEvent(
  'participant.left',
  participantLeftPayloadSchema,
);
export const participantConnectedEventSchema = incidentEvent(
  'participant.connected',
  participantPresencePayloadSchema,
);
export const participantDisconnectedEventSchema = incidentEvent(
  'participant.disconnected',
  participantPresencePayloadSchema,
);
export const participantUpdatedEventSchema = incidentEvent(
  'participant.updated',
  participantUpdatedPayloadSchema,
);
export const positionSampledEventSchema = incidentEvent(
  'position.sampled',
  positionSampledPayloadSchema,
);
export const droneRegisteredEventSchema = incidentEvent(
  'drone.registered',
  droneRegisteredPayloadSchema,
);
export const droneRemovedEventSchema = incidentEvent('drone.removed', droneRemovedPayloadSchema);
export const droneTelemetrySampledEventSchema = incidentEvent(
  'drone.telemetry.sampled',
  droneTelemetrySampledPayloadSchema,
);
export const droneEventEventSchema = incidentEvent('drone.event', droneEventPayloadSchema);
export const droneStreamStateEventSchema = incidentEvent(
  'drone.stream.state',
  droneStreamStatePayloadSchema,
);
export const annotationCreatedEventSchema = incidentEvent(
  'annotation.created',
  annotationCreatedPayloadSchema,
);
export const annotationUpdatedEventSchema = incidentEvent(
  'annotation.updated',
  annotationUpdatedPayloadSchema,
);
export const annotationRemovedEventSchema = incidentEvent(
  'annotation.removed',
  annotationRemovedPayloadSchema,
);
export const messageSentEventSchema = incidentEvent('message.sent', messageSentPayloadSchema);
export const receiptUpdatedEventSchema = incidentEvent(
  'receipt.updated',
  receiptUpdatedPayloadSchema,
);
export const mediaSharedEventSchema = incidentEvent('media.shared', mediaSharedPayloadSchema);
export const liveShareStartedEventSchema = incidentEvent(
  'live_share.started',
  liveShareStartedPayloadSchema,
);
export const liveShareStoppedEventSchema = incidentEvent(
  'live_share.stopped',
  liveShareStoppedPayloadSchema,
);
export const liveShareRequestedEventSchema = incidentEvent(
  'live_share.requested',
  liveShareRequestedPayloadSchema,
);
export const liveShareDeclinedEventSchema = incidentEvent(
  'live_share.declined',
  liveShareDeclinedPayloadSchema,
);
export const groupCreatedEventSchema = incidentEvent('group.created', groupCreatedPayloadSchema);
export const messageEscalatedEventSchema = incidentEvent('message.escalated', messageEscalatedPayloadSchema);
export const droneRequestCreatedEventSchema = incidentEvent(
  'drone_request.created',
  droneRequestCreatedPayloadSchema,
);
export const droneRequestUpdatedEventSchema = incidentEvent(
  'drone_request.updated',
  droneRequestUpdatedPayloadSchema,
);
export const alertRaisedEventSchema = incidentEvent('alert.raised', alertRaisedPayloadSchema);
export const alertResolvedEventSchema = incidentEvent('alert.resolved', alertResolvedPayloadSchema);
export const bookmarkAddedEventSchema = incidentEvent('bookmark.added', bookmarkAddedPayloadSchema);
export const handoverNoteEventSchema = incidentEvent('handover.note', handoverNotePayloadSchema);

export const incidentEventSchema = z.discriminatedUnion('type', [
  incidentCreatedEventSchema,
  incidentUpdatedEventSchema,
  incidentEndedEventSchema,
  ownershipTransferredEventSchema,
  inviteCreatedEventSchema,
  inviteRevokedEventSchema,
  participantJoinedEventSchema,
  participantLeftEventSchema,
  participantConnectedEventSchema,
  participantDisconnectedEventSchema,
  participantUpdatedEventSchema,
  positionSampledEventSchema,
  droneRegisteredEventSchema,
  droneRemovedEventSchema,
  droneTelemetrySampledEventSchema,
  droneEventEventSchema,
  droneStreamStateEventSchema,
  annotationCreatedEventSchema,
  annotationUpdatedEventSchema,
  annotationRemovedEventSchema,
  messageSentEventSchema,
  receiptUpdatedEventSchema,
  mediaSharedEventSchema,
  liveShareStartedEventSchema,
  liveShareStoppedEventSchema,
  liveShareRequestedEventSchema,
  liveShareDeclinedEventSchema,
  groupCreatedEventSchema,
  messageEscalatedEventSchema,
  droneRequestCreatedEventSchema,
  droneRequestUpdatedEventSchema,
  alertRaisedEventSchema,
  alertResolvedEventSchema,
  bookmarkAddedEventSchema,
  handoverNoteEventSchema,
]);

export type ActorKind = z.infer<typeof actorKindSchema>;
export type Actor = z.infer<typeof actorSchema>;
export type IncidentEvent = z.infer<typeof incidentEventSchema>;
export type IncidentEventType = IncidentEvent['type'];
export type IncidentEventOf<TType extends IncidentEventType> = Extract<
  IncidentEvent,
  { type: TType }
>;
