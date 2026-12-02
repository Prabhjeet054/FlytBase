import { describe, expect, it } from 'vitest';
import type { IncidentEvent } from '../schemas/incident-event.js';
import type { Message } from '../schemas/message.js';
import { buildState } from '../state/reducer.js';
import type { IncidentState, ParticipantState } from '../state/types.js';
import {
  audienceLabel,
  callsignRefs,
  eventVisibleTo,
  parseMentions,
  redactStateFor,
  resolveRecipients,
} from './audience.js';

const TANK_3 = { lat: 37.40027, lng: -121.90032 };
const ids = {
  hazmat: '00000000-0000-4000-8000-000000000001',
  near: '00000000-0000-4000-8000-000000000002',
  far: '00000000-0000-4000-8000-000000000003',
  medic: '00000000-0000-4000-8000-000000000004',
};

function person(id: string, name: string, organization: string, lat: number, team?: string): ParticipantState {
  return {
    id,
    incidentId: 'i',
    displayName: name,
    organization,
    role: 'field',
    ...(team ? { team } : {}),
    deviceKind: 'phone',
    joinedAt: 0,
    lastSeenAt: 0,
    presence: 'connected',
    position: { lat, lng: TANK_3.lng, source: 'gps', capturedAt: 0, recordedAt: 0 },
  } as ParticipantState;
}

const state = {
  ...buildState([] as IncidentEvent[]),
  participants: {
    [ids.hazmat]: person(ids.hazmat, 'Hana Hazmat', 'Fire', TANK_3.lat, 'Hazmat'),
    [ids.near]: person(ids.near, 'Nick Near', 'Fire', TANK_3.lat + 60 / 111_320, 'Crew 1'),
    [ids.far]: person(ids.far, 'Fay Far', 'Police', TANK_3.lat + 160 / 111_320),
    [ids.medic]: person(ids.medic, 'Pat Medic', 'Paramedics', TANK_3.lat + 300 / 111_320),
  },
} as IncidentState;

describe('message audiences', () => {
  it('resolves "within 100 m of Tank 3" at send time, without the sender', () => {
    const audience = { type: 'radius' as const, ...TANK_3, radiusM: 100, label: 'within 100 m of Tank 3' };
    expect(resolveRecipients(state, audience, ids.hazmat)).toEqual([ids.near]);
    expect(audienceLabel(state, audience)).toBe('within 100 m of Tank 3');
  });

  it('resolves organisation and team groups; incident-wide has no list', () => {
    expect(resolveRecipients(state, { type: 'group', groupId: 'org:Paramedics' }, ids.hazmat)).toEqual([ids.medic]);
    expect(resolveRecipients(state, { type: 'group', groupId: 'team:Crew 1' }, ids.hazmat)).toEqual([ids.near]);
    expect(resolveRecipients(state, { type: 'all' }, ids.hazmat)).toBeUndefined();
  });

  it('lets only the sender and recipients see a private message', () => {
    const message: Message = {
      id: '00000000-0000-4000-8000-0000000000aa',
      incidentId: 'i',
      from: ids.hazmat,
      audience: { type: 'direct', participantIds: [ids.near] },
      priority: 'normal',
      requiresAck: false,
      body: 'Is the valve shut?',
      attachments: [],
      clientId: '00000000-0000-4000-8000-0000000000ab',
      createdAt: 0,
      recipients: [ids.near],
    };
    const event = { type: 'message.sent', payload: message } as IncidentEvent;
    expect(eventVisibleTo(event, ids.near)).toBe(true);
    expect(eventVisibleTo(event, ids.hazmat)).toBe(true);
    expect(eventVisibleTo(event, ids.far)).toBe(false);
    const receipt = {
      type: 'receipt.updated',
      payload: { messageId: message.id, participantId: ids.near, readAt: 1, visibleTo: [ids.hazmat, ids.near] },
    } as IncidentEvent;
    expect(eventVisibleTo(receipt, ids.hazmat)).toBe(true);
    expect(eventVisibleTo(receipt, ids.far)).toBe(false);
    const withMessage = { ...state, messages: { [message.id]: message } } as IncidentState;
    expect(Object.keys(redactStateFor(withMessage, ids.far).messages)).toEqual([]);
    expect(Object.keys(redactStateFor(withMessage, ids.near).messages)).toEqual([message.id]);
  });

  it('finds @mentions and #callsigns', () => {
    expect(parseMentions('@Pat can you check? cc @nick near', state.participants)).toEqual([ids.near, ids.medic].sort());
    expect(callsignRefs('Keep out of #Z-1 and #H-12, not #z-3')).toEqual(['Z-1', 'H-12']);
  });
});
