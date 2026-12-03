import { z } from 'zod';
import { alertSchema } from './alert.js';
import { annotationSchema } from './annotation.js';
import { droneSchema } from './drone.js';
import { droneRequestSchema } from './drone-request.js';
import { incidentSchema, incidentTypeSchema, manualWindSchema } from './incident.js';
import { mediaRefSchema } from './media.js';
import { messageSchema } from './message.js';
import { participantRoleSchema, participantSchema } from './participant.js';
import { positionSchema } from './position.js';
import {
  deviceKindSchema,
  latitudeSchema,
  latLngSchema,
  longitudeSchema,
  timestampMsSchema,
  uuidSchema,
} from './primitives.js';
import { receiptSchema } from './receipt.js';
import { telemetrySchema } from './telemetry.js';

export const incidentUpdatedPayloadSchema = z
  .object({
    title: z.string().min(1).optional(),
    type: incidentTypeSchema.optional(),
    location: latLngSchema.optional(),
    siteId: z.string().min(1).nullable().optional(),
    wind: manualWindSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'incident.updated changes at least one field',
  });

export const incidentEndedPayloadSchema = z.object({
  endedAt: timestampMsSchema,
  closedBy: z.string().min(1),
});

export const ownershipTransferredPayloadSchema = z.object({
  fromParticipantId: uuidSchema,
  toParticipantId: uuidSchema,
});

export const inviteCreatedPayloadSchema = z.object({
  inviteId: uuidSchema,
  role: participantRoleSchema,
  createdBy: uuidSchema,
});

export const inviteRevokedPayloadSchema = z.object({
  inviteId: uuidSchema,
});

export const participantLeftPayloadSchema = z.object({
  participantId: uuidSchema,
  leftAt: timestampMsSchema,
});

export const participantPresencePayloadSchema = z.object({
  participantId: uuidSchema,
  at: timestampMsSchema,
});

export const participantUpdatedPayloadSchema = z.object({
  participantId: uuidSchema,
  displayName: z.string().min(1).optional(),
  organization: z.string().optional(),
  role: participantRoleSchema.optional(),
  team: z.string().min(1).nullable().optional(),
  deviceKind: deviceKindSchema.optional(),
  joinMs: z.number().int().nonnegative().optional(),
});

export const droneRemovedPayloadSchema = z.object({
  droneId: uuidSchema,
});

export const droneDetectionPayloadSchema = z.object({
  label: z.string().min(1),
  confidence: z.number().min(0).max(1),
  lat: latitudeSchema,
  lng: longitudeSchema,
  streamId: z.string().min(1).max(16),
  bbox: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().nonnegative(),
      height: z.number().nonnegative(),
    })
    .optional(),
});

export const droneEventPayloadSchema = z.object({
  droneId: uuidSchema,
  name: z.string().min(1),
  detail: z.string().optional(),
  detection: droneDetectionPayloadSchema.optional(),
});

export const droneStreamStateSchema = z.enum([
  'live',
  'delayed',
  'frozen',
  'stopped',
  'stale',
  'disconnected',
  'unavailable',
]);

export const droneStreamStatePayloadSchema = z.object({
  droneId: uuidSchema,
  streamId: z.string().min(1).max(16).optional(),
  state: droneStreamStateSchema,
});

export const annotationRemovedPayloadSchema = z.object({
  annotationId: uuidSchema,
  removedAt: timestampMsSchema,
});

export const mediaSharedPayloadSchema = z.object({
  incidentId: uuidSchema,
  sharedBy: uuidSchema,
  media: mediaRefSchema,
  caption: z.string().min(1).max(500).optional(),
  footprint: z.array(latLngSchema).min(3).max(8).optional(),
  pose: z
    .object({
      lat: latitudeSchema,
      lng: longitudeSchema,
      altM: z.number().nonnegative(),
      headingDeg: z.number().min(0).max(360),
      gimbalPitchDeg: z.number(),
      gimbalYawDeg: z.number(),
      fovHDeg: z.number().positive(),
      fovVDeg: z.number().positive(),
      zoom: z.number().positive(),
      streamKind: z.enum(['rgb', 'thermal']),
    })
    .optional(),
});

export const liveShareStopReasonSchema = z.enum([
  'stopped',
  'time_limit',
  'left',
  'disconnected',
  'low_battery',
]);

export const liveShareStartedPayloadSchema = z.object({
  shareId: uuidSchema,
  participantId: uuidSchema,
  url: z.string().min(1).optional(),
  /** 'phone' for a participant's camera sent over the socket frame pipeline. */
  source: z.enum(['phone', 'link']).optional(),
  /** Set when the share answers a "Can you show me?" request. */
  requestId: uuidSchema.optional(),
});

export const liveShareStoppedPayloadSchema = z.object({
  shareId: uuidSchema,
  stoppedAt: timestampMsSchema,
  reason: liveShareStopReasonSchema.optional(),
});

export const messageEscalatedPayloadSchema = z.object({
  messageId: uuidSchema,
  participantIds: z.array(uuidSchema).min(1).max(2_000),
  escalatedAt: timestampMsSchema,
  by: z.union([z.literal('auto'), uuidSchema]),
});

export const groupCreatedPayloadSchema = z.object({
  groupId: uuidSchema,
  name: z.string().min(1).max(60),
  memberIds: z.array(uuidSchema).min(1).max(200),
  createdBy: uuidSchema,
  createdAt: timestampMsSchema,
});

export const liveShareRequestedPayloadSchema = z.object({
  requestId: uuidSchema,
  participantId: uuidSchema,
  requestedBy: uuidSchema,
  requestedAt: timestampMsSchema,
});

export const liveShareDeclinedPayloadSchema = z.object({
  requestId: uuidSchema,
  declinedAt: timestampMsSchema,
});

export const alertResolvedPayloadSchema = z.object({
  alertId: uuidSchema,
  resolvedAt: timestampMsSchema,
});

export const bookmarkAddedPayloadSchema = z.object({
  bookmarkId: uuidSchema,
  timelineAt: timestampMsSchema,
  note: z.string().optional(),
  createdBy: uuidSchema,
});

export const handoverNotePayloadSchema = z.object({
  note: z.string().min(1),
  createdBy: uuidSchema,
  createdAt: timestampMsSchema,
  handoverId: uuidSchema.optional(),
  targetParticipantId: uuidSchema.optional(),
  targetInviteId: uuidSchema.optional(),
});

export const incidentCreatedPayloadSchema = incidentSchema;
export const participantJoinedPayloadSchema = participantSchema;
export const positionSampledPayloadSchema = positionSchema;
export const droneRegisteredPayloadSchema = droneSchema;
export const droneTelemetrySampledPayloadSchema = telemetrySchema;
export const annotationCreatedPayloadSchema = annotationSchema;
export const annotationUpdatedPayloadSchema = annotationSchema;
export const messageSentPayloadSchema = messageSchema;
export const receiptUpdatedPayloadSchema = receiptSchema;
export const droneRequestCreatedPayloadSchema = droneRequestSchema;
export const droneRequestUpdatedPayloadSchema = droneRequestSchema;
export const alertRaisedPayloadSchema = alertSchema;
