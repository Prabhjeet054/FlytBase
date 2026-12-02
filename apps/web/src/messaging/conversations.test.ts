import { buildState, type IncidentState, type Message, type ParticipantState } from '@lir/shared';
import { describe, expect, it } from 'vitest';
import { audienceForKey, conversationKey, conversationsFor } from './conversations';

const me = '00000000-0000-4000-8000-000000000001';
const ana = '00000000-0000-4000-8000-000000000002';

function message(id: string, from: string, audience: Message['audience'], extra: Partial<Message> = {}): Message {
  return {
    id,
    incidentId: 'i',
    from,
    audience,
    priority: 'normal',
    requiresAck: false,
    body: 'hi',
    attachments: [],
    clientId: id,
    createdAt: Number(id.slice(-1)),
    ...extra,
  };
}

const state = {
  ...buildState([]),
  participants: {
    [me]: { id: me, displayName: 'Me', organization: 'Fire', team: 'Crew 1' } as ParticipantState,
    [ana]: { id: ana, displayName: 'Ana Leader', organization: 'Fire' } as ParticipantState,
  },
  messages: {
    'a-1': message('00000000-0000-4000-8000-0000000000a1', ana, { type: 'direct', participantIds: [me] }, { recipients: [me] }),
    'a-2': message('00000000-0000-4000-8000-0000000000a2', ana, { type: 'all' }),
  },
} as unknown as IncidentState;

describe('conversations', () => {
  it('groups a direct message under the other person and counts unread', () => {
    const list = conversationsFor(state, me);
    expect(list[0]!.title).toBe('Everyone');
    const direct = list.find((item) => item.key === `direct:${ana}`);
    expect(direct).toMatchObject({ title: 'Ana Leader', unread: 1 });
    expect(list.map((item) => item.key)).toContain('group:org:Fire');
    expect(list.map((item) => item.key)).toContain('group:team:Crew 1');
  });

  it('replies to the same audience', () => {
    const sent = message('00000000-0000-4000-8000-0000000000a3', me, { type: 'direct', participantIds: [ana] });
    expect(conversationKey(sent, me)).toBe(`direct:${ana}`);
    expect(audienceForKey(`direct:${ana}`, [])).toEqual({ type: 'direct', participantIds: [ana] });
    expect(audienceForKey('group:org:Paramedics', [])).toEqual({ type: 'group', groupId: 'org:Paramedics' });
  });
});
