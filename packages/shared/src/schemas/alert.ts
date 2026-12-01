import { z } from 'zod';
import { timestampMsSchema, uuidSchema } from './primitives.js';

export const alertKindSchema = z.enum([
  'geofence_entry',
  'participant_stationary',
  'participant_silent',
  'drone_low_battery',
  'drone_rth',
  'drone_link_lost',
  'stream_frozen',
  'zone_changed',
  'custom',
]);

export const alertSeveritySchema = z.enum(['info', 'warn', 'critical']);

export const alertSubjectSchema = z.object({
  participantId: uuidSchema.optional(),
  droneId: uuidSchema.optional(),
  annotationId: uuidSchema.optional(),
});

export const alertSchema = z.object({
  id: uuidSchema,
  kind: alertKindSchema,
  severity: alertSeveritySchema,
  subject: alertSubjectSchema,
  message: z.string().min(1),
  createdAt: timestampMsSchema,
  resolvedAt: timestampMsSchema.optional(),
});

export type AlertKind = z.infer<typeof alertKindSchema>;
export type AlertSeverity = z.infer<typeof alertSeveritySchema>;
export type AlertSubject = z.infer<typeof alertSubjectSchema>;
export type Alert = z.infer<typeof alertSchema>;
