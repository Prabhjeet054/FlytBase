import { z } from 'zod';
import { deviceKindSchema, timestampMsSchema, uuidSchema } from './primitives.js';

export const participantRoleSchema = z.enum([
  'owner',
  'commander',
  'operator',
  'field',
  'remote',
  'observer',
]);

export const participantSchema = z.object({
  id: uuidSchema,
  incidentId: uuidSchema,
  displayName: z.string().min(1),
  organization: z.string(),
  role: participantRoleSchema,
  team: z.string().min(1).optional(),
  joinedAt: timestampMsSchema,
  leftAt: timestampMsSchema.optional(),
  deviceKind: deviceKindSchema,
  lastSeenAt: timestampMsSchema,
});

export type ParticipantRole = z.infer<typeof participantRoleSchema>;
export type Participant = z.infer<typeof participantSchema>;
