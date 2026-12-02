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

/** Wind set by hand by command. `fromDeg` is where the wind blows from (0 = north). */
export const manualWindSchema = z.object({
  speedMps: z.number().min(0).max(80),
  fromDeg: z.number().min(0).lt(360),
  setAt: timestampMsSchema,
  setBy: uuidSchema,
});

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
    wind: manualWindSchema.optional(),
  })
  .refine((incident) => (incident.status === 'ended') === (incident.endedAt !== undefined), {
    message: 'An ended incident has endedAt, and an active incident does not',
    path: ['endedAt'],
  });

export type IncidentType = z.infer<typeof incidentTypeSchema>;
export type IncidentStatus = z.infer<typeof incidentStatusSchema>;
export type Incident = z.infer<typeof incidentSchema>;
export type ManualWind = z.infer<typeof manualWindSchema>;
