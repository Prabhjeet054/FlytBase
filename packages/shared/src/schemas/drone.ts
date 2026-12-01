import { z } from 'zod';
import { timestampMsSchema, uuidSchema } from './primitives.js';

export const droneSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1),
  model: z.string().min(1),
  source: z.string().min(1),
  capabilities: z.array(z.string()),
  status: z.string(),
  lastTelemetryAt: timestampMsSchema,
});

export type Drone = z.infer<typeof droneSchema>;
