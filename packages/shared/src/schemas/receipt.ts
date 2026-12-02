import { z } from 'zod';
import { timestampMsSchema, uuidSchema } from './primitives.js';

/**
 * A receipt for one subject: a message, or a no-go zone version that must be
 * confirmed as "Seen". `messageId` holds the subject id in both cases.
 */
export const receiptSubjectSchema = z.enum(['message', 'zone', 'knowledge']);

export const receiptSchema = z.object({
  messageId: uuidSchema,
  subject: receiptSubjectSchema.optional(),
  participantId: uuidSchema,
  deliveredAt: timestampMsSchema.optional(),
  readAt: timestampMsSchema.optional(),
  ackedAt: timestampMsSchema.optional(),
});

export type Receipt = z.infer<typeof receiptSchema>;
