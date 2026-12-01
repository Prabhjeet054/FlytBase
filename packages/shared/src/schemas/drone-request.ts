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
]);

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
});

export type DroneRequestKind = z.infer<typeof droneRequestKindSchema>;
export type DroneRequestStatus = z.infer<typeof droneRequestStatusSchema>;
export type DroneRequestTarget = z.infer<typeof droneRequestTargetSchema>;
export type DroneRequestTimestamps = z.infer<typeof droneRequestTimestampsSchema>;
export type DroneRequest = z.infer<typeof droneRequestSchema>;
