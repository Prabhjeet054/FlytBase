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
  /** Field photos: 'uploading' once the thumbnail is in, 'ready' with the full image. */
  status: z.enum(['uploading', 'ready']).optional(),
  accuracyM: z.number().nonnegative().optional(),
  /** Nearest named site structure, e.g. "Building C". */
  nearestFeature: z.string().min(1).max(120).optional(),
  /** Callsigns of the zones the photo was taken in. */
  zones: z.array(z.string().min(1).max(40)).max(20).optional(),
  caption: z.string().min(1).max(500).optional(),
  tags: z.array(z.string().min(1).max(40)).max(10).optional(),
  important: z.boolean().optional(),
  /** Voice notes: up to 48 bars of loudness (0–1), and an optional browser transcript. */
  waveform: z.array(z.number().min(0).max(1)).max(48).optional(),
  transcript: z.string().min(1).max(1_000).optional(),
});

export type MediaKind = z.infer<typeof mediaKindSchema>;
export type MediaRef = z.infer<typeof mediaRefSchema>;
