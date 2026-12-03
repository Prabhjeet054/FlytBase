import { describe, expect, it } from 'vitest';
import type { IncidentEvent } from '../schemas/incident-event.js';
import { buildState } from '../state/reducer.js';
import type { IncidentState } from '../state/types.js';
import { buildFeed, filterFeed } from './feedItems.js';

const me = '00000000-0000-4000-8000-000000000001';
const ana = '00000000-0000-4000-8000-000000000002';
const ben = '00000000-0000-4000-8000-000000000003';
const drone = 'd0000001-0000-4000-8000-000000000001';
const zone = '00000000-0000-4000-8000-0000000000z1'.replace('z1', 'f1');

let seq = 0;
function event(type: string, payload: unknown, actorId = ana): IncidentEvent {
  seq += 1;
  return {
    incidentId: 'i',
    seq,
    type,
    actor: { kind: 'participant', id: actorId },
    occurredAt: 1_000 + seq,
    recordedAt: 1_000 + seq,
    payload,
  } as IncidentEvent;
}

function message(id: string, from: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    incidentId: 'i',
    from,
    audience: { type: 'all' },
    priority: 'normal',
    requiresAck: false,
    body: 'hello',
    attachments: [],
    clientId: id,
    createdAt: 1,
    ...extra,
  };
}

const state = {
  ...buildState([]),
  participants: {
    [me]: { id: me, displayName: 'Me', organization: 'Fire' },
    [ana]: { id: ana, displayName: 'Ana Crew', organization: 'Fire' },
    [ben]: { id: ben, displayName: 'Ben Police', organization: 'Police' },
  },
  drones: { [drone]: { id: drone, name: 'Drone 1' } },
  annotations: {
    [zone]: {
      id: zone,
      category: 'no_go',
      label: 'Chlorine leak at Tank 3',
      callsign: 'Z-1',
      createdBy: ana,
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 2], [2, 2], [2, 0], [0, 0]]] },
    },
  },
} as unknown as IncidentState;

const events = [
  event('message.sent', message('00000000-0000-4000-8000-0000000000a1', ana, { body: 'Keep out of #Z-1' })),
  event(
    'message.sent',
    message('00000000-0000-4000-8000-0000000000a2', ana, {
      audience: { type: 'direct', participantIds: [ben] },
      recipients: [ben],
      body: 'private',
    }),
  ),
  event(
    'message.sent',
    message('00000000-0000-4000-8000-0000000000a3', ana, {
      priority: 'urgent',
      requiresAck: true,
      body: 'ALL CREWS PULL BACK NOW',
    }),
  ),
  event('annotation.created', (state.annotations as Record<string, unknown>)[zone]),
  event(
    'drone.event',
    {
      droneId: drone,
      name: 'detection',
      detection: { label: 'person', confidence: 0.92, lat: 1, lng: 1, streamId: 'thermal' },
    },
    drone,
  ),
  event('media.shared', {
    incidentId: 'i',
    sharedBy: drone,
    media: { id: '00000000-0000-4000-8000-0000000000b1', kind: 'snapshot', mime: 'image/jpeg', bytes: 1, thumbUrl: 'x', url: 'x', capturedAt: 1 },
  }),
  event('participant.joined', { id: ben, displayName: 'Ben Police', organization: 'Police' }, ben),
  event('position.sampled', {}),
];

describe('incident feed', () => {
  it('derives items newest first, hides other people’s direct messages and keyframes', () => {
    const feed = buildFeed(events, state, me);
    expect(feed.map((entry) => entry.kind)).toEqual(['person', 'detection', 'zone', 'order', 'message']);
    expect(feed.find((entry) => entry.title === 'private')).toBeUndefined();
    expect(buildFeed(events, state, ben).some((entry) => entry.title === 'private')).toBe(true);
  });

  it('carries who, where and context', () => {
    const feed = buildFeed(events, state, me);
    const detection = feed.find((entry) => entry.kind === 'detection')!;
    expect(detection).toMatchObject({ actorName: 'Drone 1', droneId: drone, lat: 1, lng: 1, important: true });
    const message = feed.find((entry) => entry.kind === 'message')!;
    expect(message).toMatchObject({ actorName: 'Ana Crew', actorOrg: 'Fire', annotationId: zone });
    expect(feed.find((entry) => entry.kind === 'zone')).toMatchObject({ lat: 1, lng: 1, title: 'Z-1 Chlorine leak at Tank 3 added' });
  });

  it('filters by kind, importance and search', () => {
    const feed = buildFeed(events, state, me);
    expect(filterFeed(feed, { filter: 'orders', importantOnly: false, query: '' }).map((entry) => entry.title)).toEqual([
      'ALL CREWS PULL BACK NOW',
    ]);
    expect(filterFeed(feed, { filter: 'all', importantOnly: false, query: 'tank 3' }).map((entry) => entry.kind)).toEqual([
      'zone',
      'message',
    ]);
    expect(filterFeed(feed, { filter: 'all', importantOnly: true, query: '' }).every((entry) => entry.important)).toBe(true);
  });
});
