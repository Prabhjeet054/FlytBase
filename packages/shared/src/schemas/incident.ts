import { z } from 'zod';
import { latLngSchema, timestampMsSchema, uuidSchema } from './primitives.js';

export const incidentTypeSchema = z.enum([
  'fire',
  'search',
  'security',
  'structural',
  'flood',
  'other',
]);

export const incidentStatusSchema = z.enum(['active', 'ended']);

export const incidentSchema = z
  .object({
    id: uuidSchema,
    title: z.string().min(1),
    type: incidentTypeSchema,
    status: incidentStatusSchema,
    createdAt: timestampMsSchema,
    endedAt: timestampMsSchema.optional(),
    ownerParticipantId: uuidSchema,
    location: latLngSchema,
    siteId: z.string().min(1).optional(),
  })
  .refine((incident) => (incident.status === 'ended') === (incident.endedAt !== undefined), {
    message: 'An ended incident has endedAt, and an active incident does not',
    path: ['endedAt'],
  });

export type IncidentType = z.infer<typeof incidentTypeSchema>;
export type IncidentStatus = z.infer<typeof incidentStatusSchema>;
export type Incident = z.infer<typeof incidentSchema>;
