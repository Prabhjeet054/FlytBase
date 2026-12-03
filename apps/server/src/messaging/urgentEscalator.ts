import {
  URGENT_ESCALATE_AFTER_MS,
  isUrgentOrder,
  unacknowledged,
  type IncidentEvent,
  type Message,
} from '@lir/shared';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';

/** Escalate every 30 s, at most this many times, while anyone has not acknowledged. */
export const MAX_AUTO_ESCALATIONS = 5;

export interface UrgentEscalatorDeps {
  eventStore: EventStore;
  projections: IncidentProjectionManager;
  /** Push an urgent order straight to a participant's devices (outside the event stream). */
  pushUrgent: (participantId: string, message: Message) => void;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/**
 * Urgent orders that are not acknowledged within 30 s are escalated: a
 * `message.escalated` event (so the sender sees who, and the log records it)
 * and a fresh push to those devices, which vibrate and sound again.
 */
export class UrgentEscalator {
  private readonly timers = new Map<string, unknown>();
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly deps: UrgentEscalatorDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  handleEvent(event: IncidentEvent): void {
    if (event.type === 'message.sent' && isUrgentOrder(event.payload)) {
      this.schedule(event.incidentId, event.payload.id, 1);
    }
    if (event.type === 'message.escalated') {
      void this.push(event.incidentId, event.payload.messageId, event.payload.participantIds);
    }
  }

  close(): void {
    for (const timer of this.timers.values()) this.clearTimer(timer);
    this.timers.clear();
  }

  private schedule(incidentId: string, messageId: string, round: number): void {
    const timer = this.setTimer(() => {
      this.timers.delete(messageId);
      void this.escalate(incidentId, messageId, round);
    }, URGENT_ESCALATE_AFTER_MS);
    this.timers.set(messageId, timer);
  }

  private async escalate(incidentId: string, messageId: string, round: number): Promise<void> {
    const state = await this.deps.projections.getOrLoad(incidentId);
    const message = state.messages[messageId];
    if (!message || state.incident?.status === 'ended') return;
    const pending = unacknowledged(state, message);
    if (pending.length === 0) return;
    const at = this.now();
    await this.deps.eventStore.append(incidentId, 'message.escalated', { kind: 'system', id: 'urgent-escalator' }, at, {
      messageId,
      participantIds: pending,
      escalatedAt: at,
      by: 'auto',
    });
    if (round < MAX_AUTO_ESCALATIONS) this.schedule(incidentId, messageId, round + 1);
  }

  private async push(incidentId: string, messageId: string, participantIds: readonly string[]): Promise<void> {
    const state = await this.deps.projections.getOrLoad(incidentId);
    const message = state.messages[messageId];
    if (!message) return;
    for (const participantId of participantIds) this.deps.pushUrgent(participantId, message);
  }
}
