import { z } from 'zod';
import { mediaRefSchema } from './media.js';
import { latitudeSchema, longitudeSchema, timestampMsSchema, uuidSchema } from './primitives.js';

export const messagePrioritySchema = z.enum(['normal', 'urgent']);

export const audienceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({
    type: z.literal('direct'),
    participantIds: z.array(uuidSchema).min(1),
  }),
  z.object({
    type: z.literal('group'),
    groupId: z.string().min(1),
  }),
  z.object({
    type: z.literal('area'),
    annotationId: uuidSchema,
  }),
]);

export const messageContextSchema = z.object({
  annotationId: uuidSchema.optional(),
  lat: latitudeSchema.optional(),
  lng: longitudeSchema.optional(),
  droneId: uuidSchema.optional(),
  frameId: z.string().min(1).optional(),
  timelineAt: timestampMsSchema.optional(),
});

export const messageSchema = z.object({
  id: uuidSchema,
  incidentId: uuidSchema,
  from: uuidSchema,
  audience: audienceSchema,
  priority: messagePrioritySchema,
  requiresAck: z.boolean(),
  body: z.string().max(2000),
  attachments: z.array(mediaRefSchema),
  context: messageContextSchema.optional(),
  clientId: uuidSchema,
  createdAt: timestampMsSchema,
});

export type MessagePriority = z.infer<typeof messagePrioritySchema>;
export type Audience = z.infer<typeof audienceSchema>;
export type MessageContext = z.infer<typeof messageContextSchema>;
export type Message = z.infer<typeof messageSchema>;
