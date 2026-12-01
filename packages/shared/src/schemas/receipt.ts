import { z } from 'zod';
import { timestampMsSchema, uuidSchema } from './primitives.js';

export const receiptSchema = z.object({
  messageId: uuidSchema,
  participantId: uuidSchema,
  deliveredAt: timestampMsSchema.optional(),
  readAt: timestampMsSchema.optional(),
  ackedAt: timestampMsSchema.optional(),
});

export type Receipt = z.infer<typeof receiptSchema>;
