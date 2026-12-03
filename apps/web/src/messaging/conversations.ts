import {
  audienceLabel,
  groupId,
  messageIsFor,
  parseGroupId,
  type Audience,
  type IncidentState,
  type Message,
} from '@lir/shared';

export interface Conversation {
  key: string;
  title: string;
  audience: Audience;
  unread: number;
  lastAt: number;
}

/** Which conversation a message belongs to, from the viewer's side. */
export function conversationKey(message: Message, viewerId: string | undefined): string {
  const { audience } = message;
  switch (audience.type) {
    case 'all':
      return 'all';
    case 'command':
      return 'command';
    case 'direct': {
      const others = [message.from, ...audience.participantIds].filter((id) => id !== viewerId);
      return `direct:${[...new Set(others)].sort().join(',')}`;
    }
    case 'group':
      return `group:${audience.groupId.includes(':') ? audience.groupId : groupId('team', audience.groupId)}`;
    case 'area':
      return `area:${audience.annotationId}`;
    case 'radius':
      return `radius:${audience.label}`;
  }
}

/** The audience to reply to in a conversation. */
export function audienceForKey(key: string, messages: readonly Message[]): Audience {
  if (key === 'all') return { type: 'all' };
  if (key === 'command') return { type: 'command' };
  const [kind, rest = ''] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  if (kind === 'direct') return { type: 'direct', participantIds: rest.split(',').filter(Boolean) };
  if (kind === 'group') return { type: 'group', groupId: rest };
  if (kind === 'area') return { type: 'area', annotationId: rest };
  const last = [...messages].reverse().find((message) => message.audience.type === 'radius');
  return last?.audience ?? { type: 'all' };
}

export function isUnread(state: IncidentState, message: Message, viewerId: string | undefined): boolean {
  if (!viewerId || message.from === viewerId) return false;
  const receipt = state.receipts[message.id]?.[viewerId];
  return receipt?.readAt === undefined && receipt?.ackedAt === undefined;
}

/**
 * Conversations for a viewer: Everyone, their organisation and team, custom
 * groups they are in, and every conversation they have messages in.
 */
export function conversationsFor(state: IncidentState, viewerId: string | undefined): Conversation[] {
  const me = viewerId ? state.participants[viewerId] : undefined;
  const byKey = new Map<string, Conversation>();
  const ensure = (key: string, audience: Audience, title?: string) => {
    if (!byKey.has(key)) {
      byKey.set(key, { key, audience, title: title ?? audienceLabel(state, audience), unread: 0, lastAt: 0 });
    }
    return byKey.get(key)!;
  };
  ensure('all', { type: 'all' }, 'Everyone');
  if (me?.organization) {
    const id = groupId('org', me.organization);
    ensure(`group:${id}`, { type: 'group', groupId: id });
  }
  if (me?.team) {
    const id = groupId('team', me.team);
    ensure(`group:${id}`, { type: 'group', groupId: id });
  }
  for (const group of Object.values(state.groups)) {
    if (viewerId && group.memberIds.includes(viewerId)) {
      const id = groupId('custom', group.groupId);
      ensure(`group:${id}`, { type: 'group', groupId: id }, group.name);
    }
  }
  for (const message of Object.values(state.messages)) {
    if (viewerId && !messageIsFor(state, message, viewerId)) continue;
    const key = conversationKey(message, viewerId);
    let title: string | undefined;
    if (message.audience.type === 'direct') {
      const others = key.slice('direct:'.length).split(',');
      title = others.map((id) => state.participants[id]?.displayName ?? 'Someone').join(', ');
    } else if (message.audienceLabel) {
      title = message.audience.type === 'group' && parseGroupId(message.audience.groupId).kind === 'custom'
        ? undefined
        : message.audienceLabel;
    }
    const conversation = ensure(key, message.audience, title);
    conversation.lastAt = Math.max(conversation.lastAt, message.createdAt);
    if (isUnread(state, message, viewerId)) conversation.unread += 1;
  }
  const [everyone, ...rest] = [...byKey.values()];
  return [everyone!, ...rest.sort((left, right) => right.lastAt - left.lastAt)];
}

export const NORMAL_MESSAGE_MAX = 500;
