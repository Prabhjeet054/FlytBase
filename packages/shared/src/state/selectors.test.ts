import { describe, expect, it } from 'vitest';
import type {
  IncidentEvent,
  IncidentEventOf,
  IncidentEventType,
} from '../schemas/incident-event.js';
import { fromEnu } from '../geo/footprint.js';
import { buildState, createInitialState } from './reducer.js';
import {
  activeZones,
  dronesSeeingPoint,
  participantsByTeam,
  pendingAcks,
  unreadFor,
  zonesContaining,
} from './selectors.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222221';
const alpha1Id = '22222222-2222-4222-8222-222222222222';
const alpha2Id = '22222222-2222-4222-8222-222222222223';
const bravo1Id = '22222222-2222-4222-8222-222222222224';
const droneId = '33333333-3333-4333-8333-333333333333';
const polyV1Id = '44444444-4444-4444-8444-444444444441';
const polyV2Id = '44444444-4444-4444-8444-444444444442';
const circleId = '44444444-4444-4444-8444-444444444443';
const pointId = '44444444-4444-4444-8444-444444444444';
const removedPolyId = '44444444-4444-4444-8444-444444444445';
const msgAllId = '55555555-5555-4555-8555-555555555551';
const msgDirectId = '55555555-5555-4555-8555-555555555552';
const msgGroupId = '55555555-5555-4555-8555-555555555553';
const msgAreaId = '55555555-5555-4555-8555-555555555554';
const msgNoAckId = '55555555-5555-4555-8555-555555555555';
const clientId = '66666666-6666-4666-8666-666666666666';

function makeEvent<T extends IncidentEventType>(
  seq: number,
  type: T,
  payload: IncidentEventOf<T>['payload'],
): IncidentEventOf<T> {
  return {
    seq,
    incidentId,
    type,
    actor: { kind: 'participant', id: ownerId },
    occurredAt: seq * 1_000,
    recordedAt: seq * 1_000 + 10,
    prevHash: seq === 1 ? '' : `hash-${seq - 1}`,
    hash: `hash-${seq}`,
    payload,
  } as IncidentEventOf<T>;
}

describe('incident state selectors', () => {
  const events: IncidentEvent[] = [
    makeEvent(1, 'incident.created', {
      id: incidentId,
      title: 'Search',
      type: 'search',
      status: 'active',
      createdAt: 1_000,
      ownerParticipantId: ownerId,
      location: { lat: 0, lng: 0 },
    }),
    makeEvent(2, 'participant.joined', {
      id: ownerId,
      incidentId,
      displayName: 'Owner',
      organization: 'Ops',
      role: 'owner',
      joinedAt: 2_000,
      deviceKind: 'desktop',
      lastSeenAt: 2_000,
    }),
    makeEvent(3, 'participant.joined', {
      id: alpha1Id,
      incidentId,
      displayName: 'Alpha 1',
      organization: 'Fire',
      role: 'field',
      team: 'Alpha',
      joinedAt: 3_000,
      deviceKind: 'phone',
      lastSeenAt: 3_000,
    }),
    makeEvent(4, 'participant.joined', {
      id: alpha2Id,
      incidentId,
      displayName: 'Alpha 2',
      organization: 'Fire',
      role: 'field',
      team: 'Alpha',
      joinedAt: 4_000,
      deviceKind: 'phone',
      lastSeenAt: 4_000,
    }),
    makeEvent(5, 'participant.joined', {
      id: bravo1Id,
      incidentId,
      displayName: 'Bravo 1',
      organization: 'EMS',
      role: 'field',
      team: 'Bravo',
      joinedAt: 5_000,
      deviceKind: 'phone',
      lastSeenAt: 5_000,
    }),
    makeEvent(6, 'participant.left', { participantId: alpha2Id, leftAt: 6_000 }),
    makeEvent(7, 'position.sampled', {
      participantId: alpha1Id,
      lat: 0.5,
      lng: 0.5,
      capturedAt: 7_000,
      receivedAt: 7_010,
    }),
    makeEvent(8, 'position.sampled', {
      participantId: bravo1Id,
      lat: 10,
      lng: 10,
      capturedAt: 8_000,
      receivedAt: 8_010,
    }),
    makeEvent(9, 'annotation.created', {
      id: polyV1Id,
      incidentId,
      kind: 'polygon',
      category: 'search_sector',
      label: 'Sector 1 v1',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
            [-1, -1],
          ],
        ],
      },
      version: 1,
      status: 'active',
      createdBy: ownerId,
      createdAt: 9_000,
    }),
    makeEvent(10, 'annotation.updated', {
      id: polyV2Id,
      incidentId,
      kind: 'polygon',
      category: 'search_sector',
      label: 'Sector 1 v2',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [2, 0],
            [2, 2],
            [0, 2],
            [0, 0],
          ],
        ],
      },
      version: 2,
      supersedesId: polyV1Id,
      status: 'active',
      createdBy: ownerId,
      createdAt: 10_000,
    }),
    makeEvent(11, 'annotation.created', {
      id: circleId,
      incidentId,
      kind: 'circle',
      category: 'hazard',
      label: 'Hazard circle',
      geometry: { type: 'Point', coordinates: [0.5, 0.5] },
      style: { radiusM: 5_000 },
      version: 1,
      status: 'active',
      createdBy: ownerId,
      createdAt: 11_000,
    }),
    makeEvent(12, 'annotation.created', {
      id: pointId,
      incidentId,
      kind: 'point',
      category: 'person',
      label: 'Marker',
      geometry: { type: 'Point', coordinates: [0.5, 0.5] },
      version: 1,
      status: 'active',
      createdBy: ownerId,
      createdAt: 12_000,
    }),
    makeEvent(13, 'annotation.created', {
      id: removedPolyId,
      incidentId,
      kind: 'polygon',
      category: 'no_go',
      label: 'Old no-go',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-2, -2],
            [2, -2],
            [2, 2],
            [-2, 2],
            [-2, -2],
          ],
        ],
      },
      version: 1,
      status: 'active',
      createdBy: ownerId,
      createdAt: 13_000,
    }),
    makeEvent(14, 'annotation.removed', { annotationId: removedPolyId, removedAt: 14_000 }),
    makeEvent(15, 'drone.registered', {
      id: droneId,
      name: 'UAV-1',
      model: 'M30T',
      source: 'sim',
      capabilities: [],
      status: 'flying',
      lastTelemetryAt: 15_000,
    }),
    makeEvent(16, 'message.sent', {
      id: msgAllId,
      incidentId,
      from: ownerId,
      audience: { type: 'all' },
      priority: 'urgent',
      requiresAck: true,
      body: 'All teams respond',
      attachments: [],
      clientId,
      createdAt: 16_000,
    }),
    makeEvent(17, 'message.sent', {
      id: msgDirectId,
      incidentId,
      from: ownerId,
      audience: { type: 'direct', participantIds: [bravo1Id] },
      priority: 'normal',
      requiresAck: false,
      body: 'Bravo check',
      attachments: [],
      clientId,
      createdAt: 17_000,
    }),
    makeEvent(18, 'message.sent', {
      id: msgGroupId,
      incidentId,
      from: ownerId,
      audience: { type: 'group', groupId: 'Alpha' },
      priority: 'normal',
      requiresAck: true,
      body: 'Alpha task',
      attachments: [],
      clientId,
      createdAt: 18_000,
    }),
    makeEvent(19, 'message.sent', {
      id: msgAreaId,
      incidentId,
      from: ownerId,
      audience: { type: 'area', annotationId: polyV2Id },
      priority: 'urgent',
      requiresAck: true,
      body: 'Leave Sector 1',
      attachments: [],
      clientId,
      createdAt: 19_000,
    }),
    makeEvent(20, 'message.sent', {
      id: msgNoAckId,
      incidentId,
      from: alpha1Id,
      audience: { type: 'all' },
      priority: 'normal',
      requiresAck: false,
      body: 'Status ok',
      attachments: [],
      clientId,
      createdAt: 20_000,
    }),
    makeEvent(21, 'receipt.updated', {
      messageId: msgAllId,
      participantId: alpha1Id,
      readAt: 21_000,
      ackedAt: 21_005,
    }),
    makeEvent(22, 'receipt.updated', {
      messageId: msgDirectId,
      participantId: bravo1Id,
      deliveredAt: 22_000,
    }),
  ];

  const state = buildState(events);

  it('returns only active polygon/circle zones in activeZones()', () => {
    const zones = activeZones(state);
    expect(zones.map((zone) => zone.id)).toEqual([polyV2Id, circleId]);
  });

  it('finds polygon and circle zones containing (lat, lng) in zonesContaining()', () => {
    expect(zonesContaining(state, 0.5, 0.5).map((z) => z.id)).toEqual([polyV2Id, circleId]);
    expect(zonesContaining(state, 1.5, 1.5).map((z) => z.id)).toEqual([polyV2Id]);
    expect(zonesContaining(state, -0.5, -0.5)).toEqual([]);
  });

  it('groups active assigned participants by team in participantsByTeam()', () => {
    const grouped = participantsByTeam(state);
    expect(Object.keys(grouped).sort()).toEqual(['Alpha', 'Bravo']);
    expect(grouped.Alpha?.map((p) => p.id)).toEqual([alpha1Id]);
    expect(grouped.Bravo?.map((p) => p.id)).toEqual([bravo1Id]);
  });

  it('returns no drones for a point when none have a current camera', () => {
    expect(dronesSeeingPoint(state, 0.5, 0.5, 1_700_000_000_000)).toEqual([]);
  });

  it('computes unreadFor(participantId) across all, direct, group, and area audiences', () => {
    // alpha1 read msgAllId, is in group Alpha (msgGroupId) and area polyV2Id (msgAreaId), sent msgNoAckId
    expect(unreadFor(state, alpha1Id).map((m) => m.id)).toEqual([msgGroupId, msgAreaId]);

    // bravo1 has deliveredAt (not readAt) on msgDirectId, is not in Alpha or polyV2Id
    expect(unreadFor(state, bravo1Id).map((m) => m.id)).toEqual([
      msgAllId,
      msgDirectId,
      msgNoAckId,
    ]);

    // owner sent msgAll, msgDirect, msgGroup, msgArea; only msgNoAckId is unread
    expect(unreadFor(state, ownerId).map((m) => m.id)).toEqual([msgNoAckId]);

    // alpha2 left the incident
    expect(unreadFor(state, alpha2Id)).toEqual([]);
  });

  it('computes pendingAcks(messageId) for messages requiring ack', () => {
    // msgAllId: alpha1 acked, alpha2 left, owner sent -> bravo1 pending
    expect(pendingAcks(state, msgAllId).map((p) => p.id)).toEqual([bravo1Id]);

    // msgGroupId: only active Alpha member is alpha1
    expect(pendingAcks(state, msgGroupId).map((p) => p.id)).toEqual([alpha1Id]);

    // msgAreaId: only alpha1 is inside polyV2Id
    expect(pendingAcks(state, msgAreaId).map((p) => p.id)).toEqual([alpha1Id]);

    // requiresAck: false -> always []
    expect(pendingAcks(state, msgNoAckId)).toEqual([]);
    expect(pendingAcks(state, 'missing-id')).toEqual([]);
  });
});

describe('dronesSeeingPoint footprints', () => {
  const now = 1_700_000_100_000;
  const origin = { lat: 37.4, lng: -121.9 };

  function place(eastM: number, northM: number) {
    return fromEnu(origin, eastM, northM);
  }

  function addDrone(
    state: ReturnType<typeof createInitialState>,
    id: string,
    name: string,
    eastM: number,
    ageMs: number,
    northM = 0,
  ) {
    const position = place(eastM, northM);
    state.drones[id] = {
      id,
      name,
      model: 'Dock Drone M30T',
      source: 'csi',
      capabilities: [],
      status: 'flying',
      lastTelemetryAt: now - ageMs,
      attached: true,
      telemetry: {},
      position: {
        lat: position.lat,
        lng: position.lng,
        headingDeg: 0,
        capturedAt: now - ageMs,
        receivedAt: now - ageMs,
      },
      camera: {
        altM: 100,
        headingDeg: 0,
        gimbalPitchDeg: -90,
        gimbalYawDeg: 0,
        fovHDeg: 80,
        fovVDeg: 60,
        zoom: 1,
        streamKind: 'thermal',
        capturedAt: now - ageMs,
        receivedAt: now - ageMs,
      },
      streamState: 'live',
      warnings: [],
    };
  }

  it('returns the drones whose live or delayed footprints contain the point', () => {
    const state = createInitialState();
    addDrone(state, '33333333-3333-4333-8333-333333333331', 'Drone 1', 0, 400);
    addDrone(state, '33333333-3333-4333-8333-333333333332', 'Drone 2', 50, 3_000);
    const oldSampleAgeMs = 10_000;
    addDrone(state, '33333333-3333-4333-8333-333333333333', 'Stale Drone', 0, oldSampleAgeMs, 250);

    const onlyFirst = place(-70, 0);
    const both = place(25, 0);
    const neither = place(0, 250);

    expect(
      dronesSeeingPoint(state, onlyFirst.lat, onlyFirst.lng, now).map((drone) => drone.name),
    ).toEqual(['Drone 1']);
    expect(
      dronesSeeingPoint(state, both.lat, both.lng, now)
        .map((drone) => drone.name)
        .sort(),
    ).toEqual(['Drone 1', 'Drone 2']);
    expect(dronesSeeingPoint(state, neither.lat, neither.lng, now)).toEqual([]);
    expect(
      dronesSeeingPoint(state, origin.lat, origin.lng, now).map((drone) => drone.name),
    ).not.toContain('Stale Drone');
  });
});
