import { describe, expect, it } from 'vitest';
import { canAppend, OPERATOR_ACTOR_ID } from './policy.js';

const ownerId = '22222222-2222-4222-8222-222222222222';

describe('canAppend', () => {
  it('allows any event while the incident is active', () => {
    expect(
      canAppend({
        status: 'active',
        type: 'handover.note',
        actor: { kind: 'participant', id: ownerId },
        ownerParticipantId: ownerId,
      }),
    ).toBe(true);
  });

  it('allows incident.ended and operator bookmarks after the incident has ended', () => {
    expect(
      canAppend({
        status: 'ended',
        type: 'incident.ended',
        actor: { kind: 'system', id: 'system' },
        ownerParticipantId: ownerId,
      }),
    ).toBe(true);
    expect(
      canAppend({
        status: 'ended',
        type: 'bookmark.added',
        actor: { kind: 'system', id: OPERATOR_ACTOR_ID },
        ownerParticipantId: ownerId,
      }),
    ).toBe(true);
    expect(
      canAppend({
        status: 'ended',
        type: 'bookmark.added',
        actor: { kind: 'participant', id: ownerId },
        ownerParticipantId: ownerId,
      }),
    ).toBe(true);
    expect(
      canAppend({
        status: 'ended',
        type: 'bookmark.added',
        actor: { kind: 'participant', id: '33333333-3333-4333-8333-333333333333' },
        ownerParticipantId: ownerId,
        actorRole: 'operator',
      }),
    ).toBe(true);
  });

  it('rejects other events after the incident has ended', () => {
    expect(
      canAppend({
        status: 'ended',
        type: 'bookmark.added',
        actor: { kind: 'participant', id: '33333333-3333-4333-8333-333333333333' },
        ownerParticipantId: ownerId,
        actorRole: 'field',
      }),
    ).toBe(false);
    expect(
      canAppend({
        status: 'ended',
        type: 'handover.note',
        actor: { kind: 'system', id: OPERATOR_ACTOR_ID },
        ownerParticipantId: ownerId,
      }),
    ).toBe(false);
  });
});
