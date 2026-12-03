import { z } from 'zod';
import { deviceKindSchema, timestampMsSchema, uuidSchema } from './primitives.js';

export const phoneNumberSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 ()-]{4,23}$/, 'Enter a phone number.');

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
  /** Optional, given at join so command can call when an order is not acknowledged. */
  phone: phoneNumberSchema.optional(),
});

export type ParticipantRole = z.infer<typeof participantRoleSchema>;
export type Participant = z.infer<typeof participantSchema>;
