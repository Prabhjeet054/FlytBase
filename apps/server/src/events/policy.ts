import type { Actor, ParticipantRole } from '@lir/shared';

/** Actor id for the passcode-gated operator console, which has no user row. */
export const OPERATOR_ACTOR_ID = 'operator';

export function canAppend(input: {
  status: string;
  type: string;
  actor: Actor;
  ownerParticipantId: string;
  actorRole?: ParticipantRole;
}): boolean {
  if (input.status !== 'ended') return true;
  if (input.type === 'incident.ended') return true;
  if (input.type !== 'bookmark.added') return false;
  if (input.actor.kind === 'system' && input.actor.id === OPERATOR_ACTOR_ID) return true;
  if (input.actor.kind !== 'participant') return false;
  if (input.actor.id === input.ownerParticipantId) return true;
  return input.actorRole === 'owner' || input.actorRole === 'operator';
}
