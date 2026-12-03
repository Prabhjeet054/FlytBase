import { z } from 'zod';
import { annotationSubmitPayloadSchema } from './annotation.js';
import {
  droneRequestKindSchema,
  droneRequestTargetSchema,
  droneRequestUrgencySchema,
} from './drone-request.js';
import { incidentEventSchema, type IncidentEvent } from './incident-event.js';
import { messageSchema } from './message.js';
import { positionSchema } from './position.js';
import { deviceKindSchema, timestampMsSchema, uuidSchema } from './primitives.js';
import type { IncidentState } from '../state/types.js';

export const clientSocketEvents = {
  sessionJoin: 'session.join',
  sessionLeave: 'session.leave',
  positionSample: 'position.sample',
  messageSend: 'message.send',
  receiptUpdate: 'receipt.update',
  annotationSubmit: 'annotation.submit',
  droneRequestSubmit: 'drone_request.submit',
  liveShareStart: 'live_share.start',
  liveShareStop: 'live_share.stop',
  bookmarkAdd: 'bookmark.add',
  handoverSubmit: 'handover.submit',
} as const;

export const serverSocketEvents = {
  logEvent: 'log.event',
  sessionReady: 'session.ready',
  sessionError: 'session.error',
} as const;

export const sessionJoinPayloadSchema = z.object({
  displayName: z.string().min(1),
  organization: z.string(),
  deviceKind: deviceKindSchema,
  clientId: uuidSchema,
  team: z.string().min(1).optional(),
});

export const sessionLeavePayloadSchema = z.object({});

export const positionSamplePayloadSchema = z.union([
  positionSchema.options[0].omit({ receivedAt: true }),
  positionSchema.options[1].omit({ receivedAt: true }),
]);

export const messageSendPayloadSchema = messageSchema.omit({
  id: true,
  incidentId: true,
  from: true,
  createdAt: true,
});

export const receiptUpdatePayloadSchema = z.object({
  messageId: uuidSchema,
  subject: z.enum(['message', 'zone', 'knowledge']).optional(),
  deliveredAt: timestampMsSchema.optional(),
  readAt: timestampMsSchema.optional(),
  ackedAt: timestampMsSchema.optional(),
});

export { annotationSubmitPayloadSchema };

export const droneRequestSubmitPayloadSchema = z.object({
  kind: droneRequestKindSchema,
  target: droneRequestTargetSchema,
  note: z.string(),
  clientId: uuidSchema,
});

export const liveShareStartPayloadSchema = z.object({
  clientId: uuidSchema,
});

export const liveShareStopPayloadSchema = z.object({
  shareId: uuidSchema,
});

export const bookmarkAddPayloadSchema = z.object({
  timelineAt: timestampMsSchema,
  note: z.string().optional(),
  clientId: uuidSchema,
});

export const handoverSubmitPayloadSchema = z.object({
  note: z.string().min(1),
  clientId: uuidSchema,
});

export const sessionReadyPayloadSchema = z.object({
  participantId: uuidSchema,
  incidentId: uuidSchema,
  seq: z.number().int().nonnegative(),
});

export const sessionErrorPayloadSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});

export type ClientToServer = {
  [clientSocketEvents.sessionJoin]: z.infer<typeof sessionJoinPayloadSchema>;
  [clientSocketEvents.sessionLeave]: z.infer<typeof sessionLeavePayloadSchema>;
  [clientSocketEvents.positionSample]: z.infer<typeof positionSamplePayloadSchema>;
  [clientSocketEvents.messageSend]: z.infer<typeof messageSendPayloadSchema>;
  [clientSocketEvents.receiptUpdate]: z.infer<typeof receiptUpdatePayloadSchema>;
  [clientSocketEvents.annotationSubmit]: z.infer<typeof annotationSubmitPayloadSchema>;
  [clientSocketEvents.droneRequestSubmit]: z.infer<typeof droneRequestSubmitPayloadSchema>;
  [clientSocketEvents.liveShareStart]: z.infer<typeof liveShareStartPayloadSchema>;
  [clientSocketEvents.liveShareStop]: z.infer<typeof liveShareStopPayloadSchema>;
  [clientSocketEvents.bookmarkAdd]: z.infer<typeof bookmarkAddPayloadSchema>;
  [clientSocketEvents.handoverSubmit]: z.infer<typeof handoverSubmitPayloadSchema>;
};

export type ServerToClient = {
  [serverSocketEvents.logEvent]: IncidentEvent;
  [serverSocketEvents.sessionReady]: z.infer<typeof sessionReadyPayloadSchema>;
  [serverSocketEvents.sessionError]: z.infer<typeof sessionErrorPayloadSchema>;
};

export const helloPayloadSchema = z.object({
  lastSeq: z.number().int().nonnegative().optional(),
});

export const eventsFetchPayloadSchema = z.object({
  fromSeq: z.number().int().positive(),
  toSeq: z.number().int().positive().optional(),
});

export const eventsBatchPayloadSchema = z.object({
  events: z.array(incidentEventSchema),
  hasMore: z.boolean().optional(),
});

export const commandAckPayloadSchema = z.object({
  clientId: uuidSchema,
  seq: z.number().int().positive(),
});

export const commandErrorPayloadSchema = z.object({
  clientId: uuidSchema,
  code: z.string().min(1),
  message: z.string().min(1),
});

export const messageSendCommandPayloadSchema = messageSchema
  .omit({
    id: true,
    incidentId: true,
    from: true,
    clientId: true,
    createdAt: true,
    recipients: true,
    audienceLabel: true,
    mentions: true,
  })
  .extend({
    id: uuidSchema.optional(),
  });

export const annotationSubmitCommandPayloadSchema = z
  .object({
    id: uuidSchema.optional(),
  })
  .and(annotationSubmitPayloadSchema);

export const annotationRemoveCommandPayloadSchema = z.object({
  annotationId: uuidSchema,
});

export const positionSampleCommandPayloadSchema = positionSchema.options[0]
  .omit({
    participantId: true,
    receivedAt: true,
  })
  .extend({
    /** Captured while offline and sent later from the outbox; capturedAt may be minutes old. */
    queued: z.boolean().optional(),
  });

export const droneRequestCommandPayloadSchema = z.object({
  id: uuidSchema.optional(),
  kind: droneRequestKindSchema,
  target: droneRequestTargetSchema,
  note: z.string().max(500),
  urgency: droneRequestUrgencySchema.optional(),
  targetLabel: z.string().max(140).optional(),
  sourceMediaId: uuidSchema.optional(),
});

/** The drone team's answer: accept (with a drone), decline (with a reason) or done. */
export const droneRequestUpdateCommandPayloadSchema = z.discriminatedUnion('action', [
  z.object({ requestId: uuidSchema, action: z.literal('accept'), droneId: uuidSchema.optional() }),
  z.object({
    requestId: uuidSchema,
    action: z.literal('decline'),
    reason: z.string().trim().min(1).max(200),
  }),
  z.object({ requestId: uuidSchema, action: z.literal('done') }),
]);

export const liveShareStartCommandPayloadSchema = z.object({
  shareId: uuidSchema.optional(),
  url: z.string().min(1).optional(),
  source: z.enum(['phone', 'link']).optional(),
  requestId: uuidSchema.optional(),
});

export const liveShareStopCommandPayloadSchema = z.object({
  shareId: uuidSchema,
  reason: z.enum(['stopped', 'time_limit', 'left', 'low_battery']).optional(),
});

export const messageResendCommandPayloadSchema = z.object({
  messageId: uuidSchema,
  /** Defaults to everyone who has not acknowledged. */
  participantIds: z.array(uuidSchema).min(1).max(2_000).optional(),
});

export const groupCreateCommandPayloadSchema = z.object({
  groupId: uuidSchema.optional(),
  name: z.string().trim().min(1).max(60),
  memberIds: z.array(uuidSchema).min(1).max(200),
});

export const liveShareRequestCommandPayloadSchema = z.object({
  requestId: uuidSchema.optional(),
  participantId: uuidSchema,
});

export const liveShareDeclineCommandPayloadSchema = z.object({
  requestId: uuidSchema,
});

export const bookmarkAddCommandPayloadSchema = z.object({
  bookmarkId: uuidSchema.optional(),
  timelineAt: timestampMsSchema,
  note: z.string().optional(),
});

function commandEnvelope<const TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) {
  return z.object({
    clientId: uuidSchema,
    type: z.literal(type),
    occurredAt: timestampMsSchema.optional(),
    payload,
  });
}

export const socketCommandSchema = z.discriminatedUnion('type', [
  commandEnvelope('message.send', messageSendCommandPayloadSchema),
  commandEnvelope('annotation.submit', annotationSubmitCommandPayloadSchema),
  commandEnvelope('annotation.remove', annotationRemoveCommandPayloadSchema),
  commandEnvelope('position.sample', positionSampleCommandPayloadSchema),
  commandEnvelope('receipt.update', receiptUpdatePayloadSchema),
  commandEnvelope('drone_request.submit', droneRequestCommandPayloadSchema),
  commandEnvelope('drone_request.update', droneRequestUpdateCommandPayloadSchema),
  commandEnvelope('live_share.start', liveShareStartCommandPayloadSchema),
  commandEnvelope('live_share.stop', liveShareStopCommandPayloadSchema),
  commandEnvelope('live_share.request', liveShareRequestCommandPayloadSchema),
  commandEnvelope('live_share.decline', liveShareDeclineCommandPayloadSchema),
  commandEnvelope('group.create', groupCreateCommandPayloadSchema),
  commandEnvelope('message.resend', messageResendCommandPayloadSchema),
  commandEnvelope('bookmark.add', bookmarkAddCommandPayloadSchema),
]);

export type HelloPayload = z.infer<typeof helloPayloadSchema>;
export type EventsFetchPayload = z.infer<typeof eventsFetchPayloadSchema>;
export type EventsBatchPayload = z.infer<typeof eventsBatchPayloadSchema>;
export type CommandAckPayload = z.infer<typeof commandAckPayloadSchema>;
export type CommandErrorPayload = z.infer<typeof commandErrorPayloadSchema>;
export type SocketCommand = z.infer<typeof socketCommandSchema>;
export type SocketCommandType = SocketCommand['type'];
export type SocketCommandOf<TType extends SocketCommandType> = Extract<
  SocketCommand,
  { type: TType }
>;
export type SocketCommandReply =
  | { ok: true; clientId: string; seq: number }
  | { ok: false; clientId: string; code: string; message: string };
export type SnapshotPayload = { state: IncidentState; lastSeq: number };
