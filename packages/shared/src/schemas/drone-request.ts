import { z } from 'zod';
import { latLngSchema, timestampMsSchema, uuidSchema } from './primitives.js';

export const droneRequestKindSchema = z.enum(['look_at', 'follow', 'revisit_detection', 'other']);

export const droneRequestStatusSchema = z.enum([
  'open',
  'accepted',
  'in_progress',
  'done',
  'declined',
]);

export const droneRequestTargetSchema = z.union([
  latLngSchema.strict(),
  z.object({ annotationId: uuidSchema }).strict(),
  z.object({ participantId: uuidSchema }).strict(),
  /** "Stay on us": everyone on a team, followed by their live positions. */
  z.object({ team: z.string().trim().min(1).max(80) }).strict(),
]);

export const droneRequestUrgencySchema = z.enum(['normal', 'urgent']);
/** Why the system suggested a drone: it already sees the target, or it is the closest able one. */
export const droneSuggestionReasonSchema = z.enum(['sees_target', 'closest', 'none']);
export const droneRequestCoverageSchema = z.enum(['covered', 'lost']);

export const droneRequestTimestampsSchema = z.object({
  createdAt: timestampMsSchema,
  updatedAt: timestampMsSchema.optional(),
  acceptedAt: timestampMsSchema.optional(),
  startedAt: timestampMsSchema.optional(),
  completedAt: timestampMsSchema.optional(),
  declinedAt: timestampMsSchema.optional(),
});

export const droneRequestSchema = z.object({
  id: uuidSchema,
  kind: droneRequestKindSchema,
  target: droneRequestTargetSchema,
  note: z.string(),
  status: droneRequestStatusSchema,
  assignedDroneId: uuidSchema.optional(),
  requestedBy: uuidSchema,
  handledBy: uuidSchema.optional(),
  timestamps: droneRequestTimestampsSchema,
  urgency: droneRequestUrgencySchema.optional(),
  /** What the requester was looking at: "Building C", "Crew 2", "Person (thermal, 92%)". */
  targetLabel: z.string().max(140).optional(),
  /** The snapshot or detection a revisit request points back to. */
  sourceMediaId: uuidSchema.optional(),
  suggestedDroneId: uuidSchema.optional(),
  suggestionReason: droneSuggestionReasonSchema.optional(),
  declineReason: z.string().max(200).optional(),
  /** For follow requests in progress: whether the assigned drone still has them in view. */
  coverage: droneRequestCoverageSchema.optional(),
  coverageChangedAt: timestampMsSchema.optional(),
});

export type DroneRequestKind = z.infer<typeof droneRequestKindSchema>;
export type DroneRequestStatus = z.infer<typeof droneRequestStatusSchema>;
export type DroneRequestTarget = z.infer<typeof droneRequestTargetSchema>;
export type DroneRequestTimestamps = z.infer<typeof droneRequestTimestampsSchema>;
export type DroneRequest = z.infer<typeof droneRequestSchema>;
export type DroneRequestUrgency = z.infer<typeof droneRequestUrgencySchema>;
export type DroneSuggestionReason = z.infer<typeof droneSuggestionReasonSchema>;
