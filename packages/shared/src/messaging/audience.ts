import { haversineMeters } from '../geo.js';
import { zoneContainsPoint } from '../annotations/geofence.js';
import type { IncidentEvent } from '../schemas/incident-event.js';
import type { Audience, Message } from '../schemas/message.js';
import type { IncidentState, ParticipantState } from '../state/types.js';

/** Group ids: `org:Fire`, `team:Crew 1`, `custom:<uuid>`. A bare id is a team (older messages). */
export type GroupKind = 'org' | 'team' | 'custom';

export function groupId(kind: GroupKind, value: string): string {
  return `${kind}:${value}`;
}

export function parseGroupId(id: string): { kind: GroupKind; value: string } {
  const match = /^(org|team|custom):(.+)$/.exec(id);
  if (match) return { kind: match[1] as GroupKind, value: match[2]! };
  return { kind: 'team', value: id };
}

function active(participant: ParticipantState): boolean {
  return participant.leftAt === undefined;
}

/** Whether a participant belongs to an audience right now. */
export function inAudience(state: IncidentState, audience: Audience, participant: ParticipantState): boolean {
  switch (audience.type) {
    case 'all':
      return true;
    case 'command':
      return participant.role === 'owner' || participant.role === 'commander';
    case 'direct':
      return audience.participantIds.includes(participant.id);
    case 'group': {
      const { kind, value } = parseGroupId(audience.groupId);
      if (kind === 'org') return participant.organization === value;
      if (kind === 'custom') return state.groups[value]?.memberIds.includes(participant.id) ?? false;
      return participant.team === value || (!audience.groupId.includes(':') && participant.organization === value);
    }
    case 'area': {
      const zone = state.annotations[audience.annotationId];
      if (!zone || zone.status !== 'active' || !participant.position) return false;
      return zoneContainsPoint(zone, participant.position);
    }
    case 'radius':
      return Boolean(
        participant.position && haversineMeters(participant.position, audience) <= audience.radiusM,
      );
  }
}

/** A readable name for an audience. */
export function audienceLabel(state: IncidentState, audience: Audience): string {
  switch (audience.type) {
    case 'all':
      return 'Everyone';
    case 'command':
      return 'Command';
    case 'direct':
      return audience.participantIds
        .map((id) => state.participants[id]?.displayName ?? 'Someone')
        .join(', ');
    case 'group': {
      const { kind, value } = parseGroupId(audience.groupId);
      return kind === 'custom' ? (state.groups[value]?.name ?? 'Group') : value;
    }
    case 'area': {
      const zone = state.annotations[audience.annotationId];
      return `People inside ${zone?.callsign ?? zone?.label ?? 'the zone'}`;
    }
    case 'radius':
      return audience.label;
  }
}

/**
 * The exact recipients at send time, excluding the sender; undefined for an
 * incident-wide message (everyone, including people who join later).
 */
export function resolveRecipients(state: IncidentState, audience: Audience, senderId: string): string[] | undefined {
  if (audience.type === 'all') return undefined;
  return Object.values(state.participants)
    .filter((participant) => active(participant) && participant.id !== senderId)
    .filter((participant) => inAudience(state, audience, participant))
    .map((participant) => participant.id)
    .sort();
}

/** Whether a message is for this participant (the sender always sees their own). */
export function messageIsFor(state: IncidentState, message: Message, participantId: string): boolean {
  if (message.from === participantId || message.audience.type === 'all') return true;
  if (message.recipients) return message.recipients.includes(participantId);
  const participant = state.participants[participantId];
  return participant ? inAudience(state, message.audience, participant) : false;
}

/**
 * Whether the server may send this event to a participant. Messages go only to
 * their sender and recorded recipients; everything else goes to everyone.
 */
export function eventVisibleTo(event: IncidentEvent, participantId: string | undefined): boolean {
  if (event.type === 'receipt.updated') {
    const { visibleTo } = event.payload;
    return !visibleTo || (participantId !== undefined && visibleTo.includes(participantId));
  }
  if (event.type !== 'message.sent') return true;
  return privateMessageVisible(event.payload, participantId);
}

/** Recorded recipients; for an older direct message without a list, the people it names. */
function deliveredTo(message: Message): readonly string[] {
  if (message.recipients) return message.recipients;
  return message.audience.type === 'direct' ? message.audience.participantIds : [];
}

function privateMessageVisible(message: Message, participantId: string | undefined): boolean {
  if (message.audience.type === 'all') return true;
  if (!participantId) return false;
  return message.from === participantId || deliveredTo(message).includes(participantId);
}

/** A copy of the state with other people's private messages (and their receipts) removed. */
export function redactStateFor(state: IncidentState, participantId: string | undefined): IncidentState {
  const hidden = Object.values(state.messages).filter((message) => !privateMessageVisible(message, participantId));
  if (hidden.length === 0) return state;
  const messages = { ...state.messages };
  const receipts = { ...state.receipts };
  for (const message of hidden) {
    delete messages[message.id];
    delete receipts[message.id];
  }
  return { ...state, messages, receipts };
}

/** People named with @First or @"First Last" in a message body. */
export function parseMentions(body: string, participants: Record<string, ParticipantState>): string[] {
  const lower = body.toLowerCase();
  const found = new Set<string>();
  for (const participant of Object.values(participants)) {
    const name = participant.displayName.toLowerCase();
    const first = name.split(/\s+/)[0] ?? name;
    const pattern = new RegExp(`(^|\\s)@(${escapeRegExp(name)}|${escapeRegExp(first)})(?![\\w-])`);
    if (pattern.test(lower)) found.add(participant.id);
  }
  return [...found].sort();
}

/** Annotation callsigns referenced as #Z-1 in a body. */
export function callsignRefs(body: string): string[] {
  return [...new Set([...body.matchAll(/#([A-Z]-\d{1,4})\b/g)].map((match) => match[1]!))];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
