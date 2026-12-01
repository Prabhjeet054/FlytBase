import { z } from 'zod';
import { latitudeSchema, longitudeSchema, timestampMsSchema, uuidSchema } from './primitives.js';

const positionBaseSchema = {
  lat: latitudeSchema,
  lng: longitudeSchema,
  accuracyM: z.number().nonnegative().optional(),
  headingDeg: z.number().min(0).max(360).optional(),
  speedMps: z.number().nonnegative().optional(),
  source: z.enum(['gps', 'manual']).optional(),
  capturedAt: timestampMsSchema,
  receivedAt: timestampMsSchema,
};

export const positionSchema = z.union([
  z.object({ participantId: uuidSchema, ...positionBaseSchema }).strict(),
  z.object({ droneId: uuidSchema, ...positionBaseSchema }).strict(),
]);

export type Position = z.infer<typeof positionSchema>;
