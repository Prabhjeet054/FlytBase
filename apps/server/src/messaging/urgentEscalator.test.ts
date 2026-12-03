import { reduce, type IncidentEvent, type IncidentState, type Message, buildState } from '@lir/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import { MAX_AUTO_ESCALATIONS, UrgentEscalator } from './urgentEscalator.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const commander = '22222222-2222-4222-8222-222222222222';
const crewA = '33333333-3333-4333-8333-333333333333';
const crewB = '44444444-4444-4444-8444-444444444444';

const order: Message = {
  id: '55555555-5555-4555-8555-555555555555',
  incidentId,
  from: commander,
  audience: { type: 'all' },
  priority: 'urgent',
  requiresAck: true,
  body: 'ALL CREWS PULL BACK NOW',
  attachments: [],
  clientId: '66666666-6666-4666-8666-666666666666',
  createdAt: 1,
  recipients: [crewA, crewB],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function harness() {
  let state: IncidentState = { ...buildState([]), messages: { [order.id]: order } } as IncidentState;
  const appended: IncidentEvent[] = [];
  const pushes: string[] = [];
  const escalator: UrgentEscalator = new UrgentEscalator({
    projections: { getOrLoad: async () => state } as unknown as IncidentProjectionManager,
    eventStore: {
      append: vi.fn(async (incident: string, type: string, actor: unknown, occurredAt: number, payload: unknown) => {
        const event = {
          incidentId: incident,
          seq: state.lastSeq + 1,
          type,
          actor,
          occurredAt,
          recordedAt: occurredAt,
          payload,
        } as IncidentEvent;
        state = reduce(state, event);
        appended.push(event);
        escalator.handleEvent(event);
        return event;
      }),
    } as unknown as EventStore,
    pushUrgent: (participantId) => pushes.push(participantId),
  });
  return {
    escalator,
    appended,
    pushes,
    ack: (participantId: string) => {
      state = {
        ...state,
        receipts: { [order.id]: { ...state.receipts[order.id], [participantId]: { messageId: order.id, participantId, ackedAt: 2 } } },
      };
    },
  };
}

describe('urgent escalation', () => {
  it('escalates only the people who have not acknowledged after 30 s, and pushes to them', async () => {
    const { escalator, appended, pushes, ack } = harness();
    escalator.handleEvent({ type: 'message.sent', incidentId, payload: order } as IncidentEvent);
    ack(crewA);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(appended).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(appended[0]).toMatchObject({ type: 'message.escalated', payload: { participantIds: [crewB], by: 'auto' } });
    await vi.waitFor(() => expect(pushes).toEqual([crewB]));
    escalator.close();
  });

  it('stops once everyone has acknowledged, and after the last round', async () => {
    const { escalator, appended, ack } = harness();
    escalator.handleEvent({ type: 'message.sent', incidentId, payload: order } as IncidentEvent);
    await vi.advanceTimersByTimeAsync(30_000 * (MAX_AUTO_ESCALATIONS + 2));
    expect(appended).toHaveLength(MAX_AUTO_ESCALATIONS);
    const second = harness();
    second.escalator.handleEvent({ type: 'message.sent', incidentId, payload: order } as IncidentEvent);
    second.ack(crewA);
    second.ack(crewB);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(second.appended).toHaveLength(0);
    escalator.close();
    second.escalator.close();
    void ack;
  });
});
