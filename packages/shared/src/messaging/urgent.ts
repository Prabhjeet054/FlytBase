import type { Message } from '../schemas/message.js';
import type { IncidentState } from '../state/types.js';
import { messageIsFor } from './audience.js';

export const URGENT_MAX_CHARS = 80;
export const URGENT_TEMPLATES = [
  'ALL CREWS PULL BACK NOW',
  'EVACUATE TO STAGING',
  'HOLD POSITION',
  'STOP WATER — ELECTRICAL',
] as const;
/** Not acknowledged after this long: escalate and highlight to the sender. */
export const URGENT_ESCALATE_AFTER_MS = 30_000;
/** No heartbeat for this long while "connected" means the device is out of signal. */
export const NO_SIGNAL_AFTER_MS = 15_000;

export type DeliveryState = 'not_delivered' | 'delivered' | 'seen' | 'acknowledged';

export interface RecipientDelivery {
  participantId: string;
  name: string;
  state: DeliveryState;
  /** When the current state was reached. */
  at?: number;
  /** Why it has not been delivered: "Offline since 14:02". */
  reason?: string;
  /** Not acknowledged within the escalation window. */
  overdue: boolean;
  escalated: boolean;
  phone?: string;
}

export function isUrgentOrder(message: Message): boolean {
  return message.priority === 'urgent' && message.requiresAck;
}

/** Everyone an urgent order must reach: the recorded list, else everyone it is for. */
export function urgentRecipients(state: IncidentState, message: Message): string[] {
  if (message.recipients) return message.recipients;
  return Object.values(state.participants)
    .filter(
      (participant) =>
        participant.id !== message.from &&
        participant.leftAt === undefined &&
        messageIsFor(state, message, participant.id),
    )
    .map((participant) => participant.id);
}

/** The per-recipient delivery picture for the sender's tracking panel. */
export function urgentDelivery(
  state: IncidentState,
  message: Message,
  now: number,
  clock: (at: number) => string,
): RecipientDelivery[] {
  const escalated = new Set((state.escalations[message.id] ?? []).flatMap((item) => item.participantIds));
  const order: Record<DeliveryState, number> = { not_delivered: 0, delivered: 1, seen: 2, acknowledged: 3 };
  return urgentRecipients(state, message)
    .map((participantId): RecipientDelivery => {
      const participant = state.participants[participantId];
      const receipt = state.receipts[message.id]?.[participantId];
      const name = participant?.displayName ?? 'Someone';
      let delivery: Pick<RecipientDelivery, 'state' | 'at' | 'reason'>;
      if (receipt?.ackedAt !== undefined) delivery = { state: 'acknowledged', at: receipt.ackedAt };
      else if (receipt?.readAt !== undefined) delivery = { state: 'seen', at: receipt.readAt };
      else if (receipt?.deliveredAt !== undefined) delivery = { state: 'delivered', at: receipt.deliveredAt };
      else if (participant?.presence === 'disconnected') {
        const since = participant.lastDisconnectedAt ?? participant.lastSeenAt;
        delivery = { state: 'not_delivered', reason: `Offline since ${clock(since)}` };
      } else if (participant && now - participant.lastSeenAt > NO_SIGNAL_AFTER_MS) {
        delivery = { state: 'not_delivered', reason: `Offline since ${clock(participant.lastSeenAt)} (no signal — likely a dead spot)` };
      } else delivery = { state: 'not_delivered', reason: 'Sending…' };
      return {
        participantId,
        name,
        ...delivery,
        overdue: delivery.state !== 'acknowledged' && now - message.createdAt >= URGENT_ESCALATE_AFTER_MS,
        escalated: escalated.has(participantId),
        ...(participant?.phone ? { phone: participant.phone } : {}),
      };
    })
    .sort((left, right) => order[left.state] - order[right.state] || left.name.localeCompare(right.name));
}

/** Recipients that still need escalating: not acknowledged. */
export function unacknowledged(state: IncidentState, message: Message): string[] {
  return urgentRecipients(state, message).filter(
    (participantId) => state.receipts[message.id]?.[participantId]?.ackedAt === undefined,
  );
}

/** Urgent orders this participant must still acknowledge, oldest first. */
export function pendingUrgentFor(state: IncidentState, participantId: string): Message[] {
  return Object.values(state.messages)
    .filter(
      (message) =>
        isUrgentOrder(message) &&
        message.from !== participantId &&
        messageIsFor(state, message, participantId) &&
        state.receipts[message.id]?.[participantId]?.ackedAt === undefined,
    )
    .sort((left, right) => left.createdAt - right.createdAt);
}
