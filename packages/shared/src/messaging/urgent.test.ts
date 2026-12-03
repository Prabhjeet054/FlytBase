import { describe, expect, it } from 'vitest';
import type { Message } from '../schemas/message.js';
import { buildState } from '../state/reducer.js';
import type { IncidentState, ParticipantState } from '../state/types.js';
import { URGENT_ESCALATE_AFTER_MS, pendingUrgentFor, unacknowledged, urgentDelivery } from './urgent.js';

const cmd = '00000000-0000-4000-8000-000000000001';
const a = '00000000-0000-4000-8000-000000000002';
const b = '00000000-0000-4000-8000-000000000003';
const c = '00000000-0000-4000-8000-000000000004';
const NOW = 1_000_000;

function person(id: string, name: string, extra: Partial<ParticipantState> = {}): ParticipantState {
  return { id, displayName: name, organization: 'Fire', role: 'field', presence: 'connected', lastSeenAt: NOW, ...extra } as ParticipantState;
}

const order: Message = {
  id: '00000000-0000-4000-8000-0000000000aa',
  incidentId: 'i',
  from: cmd,
  audience: { type: 'all' },
  priority: 'urgent',
  requiresAck: true,
  body: 'ALL CREWS PULL BACK NOW',
  attachments: [],
  clientId: '00000000-0000-4000-8000-0000000000ab',
  createdAt: NOW - URGENT_ESCALATE_AFTER_MS,
  recipients: [a, b, c],
};

const state = {
  ...buildState([]),
  participants: {
    [cmd]: person(cmd, 'Commander'),
    [a]: person(a, 'Alpha'),
    [b]: person(b, 'Bravo', { phone: '+1 555 0100' }),
    [c]: person(c, 'Charlie', { presence: 'disconnected', lastDisconnectedAt: NOW - 60_000 }),
  },
  messages: { [order.id]: order },
  receipts: {
    [order.id]: {
      [a]: { messageId: order.id, participantId: a, deliveredAt: NOW - 29_000, readAt: NOW - 28_000, ackedAt: NOW - 27_000 },
      [b]: { messageId: order.id, participantId: b, deliveredAt: NOW - 29_000 },
    },
  },
  escalations: { [order.id]: [{ participantIds: [b, c], at: NOW, by: 'auto' }] },
} as unknown as IncidentState;

describe('urgent delivery tracking', () => {
  it('lists each recipient with state, reason, overdue and phone', () => {
    const rows = urgentDelivery(state, order, NOW, (at) => `T${at}`);
    expect(rows.map((row) => [row.name, row.state])).toEqual([
      ['Charlie', 'not_delivered'],
      ['Bravo', 'delivered'],
      ['Alpha', 'acknowledged'],
    ]);
    expect(rows[0]).toMatchObject({ reason: `Offline since T${NOW - 60_000}`, overdue: true, escalated: true });
    expect(rows[1]).toMatchObject({ phone: '+1 555 0100', overdue: true });
    expect(rows[2]).toMatchObject({ at: NOW - 27_000, overdue: false });
  });

  it('knows who still has to acknowledge', () => {
    expect(unacknowledged(state, order)).toEqual([b, c]);
    expect(pendingUrgentFor(state, b).map((m) => m.id)).toEqual([order.id]);
    expect(pendingUrgentFor(state, a)).toEqual([]);
    expect(pendingUrgentFor(state, cmd)).toEqual([]);
  });
});
