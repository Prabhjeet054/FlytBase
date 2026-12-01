import { z } from 'zod';
import { latitudeSchema, longitudeSchema, timestampMsSchema, uuidSchema } from './primitives.js';

export const mediaKindSchema = z.enum(['photo', 'voice', 'snapshot', 'video_clip']);

export const mediaRefSchema = z.object({
  id: uuidSchema,
  kind: mediaKindSchema,
  mime: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  thumbUrl: z.string().min(1),
  url: z.string().min(1),
  lat: latitudeSchema.optional(),
  lng: longitudeSchema.optional(),
  headingDeg: z.number().min(0).max(360).optional(),
  capturedAt: timestampMsSchema,
});

export type MediaKind = z.infer<typeof mediaKindSchema>;
export type MediaRef = z.infer<typeof mediaRefSchema>;
