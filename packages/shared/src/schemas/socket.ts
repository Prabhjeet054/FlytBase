import { z } from 'zod';
import { annotationSubmitPayloadSchema } from './annotation.js';
import type { IncidentEvent } from './incident-event.js';
import { messageSchema } from './message.js';
import { positionSchema } from './position.js';
import { deviceKindSchema, timestampMsSchema, uuidSchema } from './primitives.js';
import { droneRequestKindSchema, droneRequestTargetSchema } from './drone-request.js';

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
