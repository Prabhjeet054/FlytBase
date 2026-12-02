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
  /** Everyone within a distance of a point ("within 100 m of Tank 3"). */
  z.object({
    type: z.literal('radius'),
    lat: latitudeSchema,
    lng: longitudeSchema,
    radiusM: z.number().positive().max(5_000),
    label: z.string().trim().min(1).max(80),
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
  /**
   * Who the server delivered it to, resolved at send time (groups and areas
   * change; review needs the exact list). Absent for incident-wide messages.
   */
  recipients: z.array(uuidSchema).max(2_000).optional(),
  /** "Everyone", "Paramedics", "within 100 m of Tank 3"… */
  audienceLabel: z.string().max(120).optional(),
  /** Participants named with @name, who are notified. */
  mentions: z.array(uuidSchema).max(50).optional(),
});

export type MessagePriority = z.infer<typeof messagePrioritySchema>;
export type Audience = z.infer<typeof audienceSchema>;
export type MessageContext = z.infer<typeof messageContextSchema>;
export type Message = z.infer<typeof messageSchema>;
