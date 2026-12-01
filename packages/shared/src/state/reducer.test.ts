import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  incidentEventSchema,
  type IncidentEvent,
  type IncidentEventOf,
  type IncidentEventType,
} from '../schemas/incident-event.js';
import { GapError, buildState, createInitialState, reduce } from './reducer.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222221';
const field1Id = '22222222-2222-4222-8222-222222222222';
const field2Id = '22222222-2222-4222-8222-222222222223';
const remoteId = '22222222-2222-4222-8222-222222222224';
const droneId = '33333333-3333-4333-8333-333333333333';
const inviteId = '44444444-4444-4444-8444-444444444444';
const annPoly1Id = '55555555-5555-4555-8555-555555555551';
const annCircleId = '55555555-5555-4555-8555-555555555552';
const annPoly2Id = '55555555-5555-4555-8555-555555555553';
const annPointId = '55555555-5555-4555-8555-555555555554';
const msg1Id = '66666666-6666-4666-8666-666666666661';
const msg2Id = '66666666-6666-4666-8666-666666666662';
const mediaId = '77777777-7777-4777-8777-777777777777';
const shareId = '88888888-8888-4888-8888-888888888888';
const reqId = '99999999-9999-4999-8999-999999999999';
const alertId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const bookmarkId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const clientId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeEvent<T extends IncidentEventType>(
  seq: number,
  type: T,
  payload: IncidentEventOf<T>['payload'],
  timestamps?: { occurredAt?: number; recordedAt?: number },
): IncidentEventOf<T> {
  const occurredAt = timestamps?.occurredAt ?? seq * 1_000;
  const recordedAt = timestamps?.recordedAt ?? seq * 1_000 + 25;
  return incidentEventSchema.parse({
    seq,
    incidentId,
    type,
    actor: { kind: 'participant', id: ownerId },
    occurredAt,
    recordedAt,
    prevHash: seq === 1 ? '' : `hash-${seq - 1}`,
    hash: `hash-${seq}`,
    payload,
  }) as IncidentEventOf<T>;
}

const incidentEventsFixture: IncidentEvent[] = [
  makeEvent(1, 'incident.created', {
    id: incidentId,
    title: 'North Ridge Chemical Fire',
    type: 'fire',
    status: 'active',
    createdAt: 1_000,
    ownerParticipantId: ownerId,
    location: { lat: 12.9716, lng: 77.5946 },
    siteId: 'site-north-ridge',
  }),
  makeEvent(2, 'invite.created', {
    inviteId,
    role: 'field',
    createdBy: ownerId,
  }),
  makeEvent(3, 'participant.joined', {
    id: ownerId,
    incidentId,
    displayName: 'Alex Morgan',
    organization: 'Fire Command',
    role: 'owner',
    team: 'Command',
    joinedAt: 3_000,
    deviceKind: 'desktop',
    lastSeenAt: 3_000,
  }),
  makeEvent(4, 'participant.joined', {
    id: field1Id,
    incidentId,
    displayName: 'Riley Chen',
    organization: 'Fire Engine 4',
    role: 'field',
    team: 'Alpha',
    joinedAt: 4_000,
    deviceKind: 'phone',
    lastSeenAt: 4_000,
  }),
  makeEvent(5, 'participant.joined', {
    id: field2Id,
    incidentId,
    displayName: 'Jordan Lee',
    organization: 'Fire Engine 4',
    role: 'field',
    team: 'Alpha',
    joinedAt: 5_000,
    deviceKind: 'phone',
    lastSeenAt: 5_000,
  }),
  makeEvent(6, 'participant.joined', {
    id: remoteId,
    incidentId,
    displayName: 'Samira Khan',
    organization: 'EMS Dispatch',
    role: 'remote',
    team: 'Bravo',
    joinedAt: 6_000,
    deviceKind: 'tablet',
    lastSeenAt: 6_000,
  }),
  makeEvent(7, 'participant.updated', {
    participantId: field1Id,
    joinMs: 840,
  }),
  makeEvent(8, 'position.sampled', {
    participantId: field1Id,
    lat: 12.972,
    lng: 77.595,
    accuracyM: 4,
    source: 'gps',
    capturedAt: 8_000,
    receivedAt: 8_015,
  }),
  makeEvent(9, 'position.sampled', {
    participantId: field2Id,
    lat: 12.973,
    lng: 77.596,
    accuracyM: 6,
    source: 'gps',
    capturedAt: 9_000,
    receivedAt: 9_012,
  }),
  makeEvent(10, 'participant.disconnected', {
    participantId: field2Id,
    at: 10_000,
  }),
  makeEvent(11, 'participant.connected', {
    participantId: field2Id,
    at: 11_000,
  }),
  makeEvent(12, 'position.sampled', {
    participantId: field1Id,
    lat: 12.9725,
    lng: 77.5955,
    accuracyM: 3,
    source: 'gps',
    capturedAt: 12_000,
    receivedAt: 12_010,
  }),
  makeEvent(13, 'drone.registered', {
    id: droneId,
    name: 'UAV-01',
    model: 'DJI M30T',
    source: 'simulator',
    capabilities: ['thermal', 'zoom'],
    status: 'airborne',
    lastTelemetryAt: 13_000,
  }),
  makeEvent(14, 'drone.stream.state', {
    droneId,
    state: 'live',
  }),
  makeEvent(15, 'position.sampled', {
    droneId,
    lat: 12.974,
    lng: 77.597,
    headingDeg: 45,
    speedMps: 9.5,
    capturedAt: 15_000,
    receivedAt: 15_008,
  }),
  makeEvent(16, 'drone.telemetry.sampled', {
    droneId,
    capturedAt: 16_000,
    receivedAt: 16_010,
    fields: {
      battery: { value: 82, unit: '%', severity: 'ok' },
      altitudeM: { value: 60, unit: 'm' },
      speedMps: { value: 9.5, unit: 'm/s' },
    },
  }),
  makeEvent(17, 'drone.telemetry.sampled', {
    droneId,
    capturedAt: 17_000,
    receivedAt: 17_012,
    fields: {
      battery: { value: 78, unit: '%', severity: 'ok' },
      windMps: { value: 7.2, unit: 'm/s', severity: 'warn' },
      gimbalPitchDeg: { value: -35, unit: 'deg' },
    },
  }),
  makeEvent(18, 'drone.event', {
    droneId,
    name: 'high_wind_warning',
    detail: 'Crosswind exceeds 7 m/s at 60m AGL',
  }),
  makeEvent(19, 'drone.telemetry.sampled', {
    droneId,
    capturedAt: 19_000,
    receivedAt: 19_010,
    fields: {
      battery: { value: 24, unit: '%', severity: 'warn' },
      thermalPeakC: { value: 312, unit: 'C', severity: 'critical' },
      rthActive: { value: false },
    },
  }),
  makeEvent(20, 'annotation.created', {
    id: annPoly1Id,
    incidentId,
    kind: 'polygon',
    category: 'hazard',
    label: 'Smoke Plume v1',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [77.59, 12.97],
          [77.6, 12.97],
          [77.6, 12.98],
          [77.59, 12.98],
          [77.59, 12.97],
        ],
      ],
    },
    version: 1,
    status: 'active',
    createdBy: ownerId,
    createdAt: 20_000,
  }),
  makeEvent(21, 'annotation.created', {
    id: annCircleId,
    incidentId,
    kind: 'circle',
    category: 'staging',
    label: 'Staging Area Alpha',
    geometry: { type: 'Point', coordinates: [77.594, 12.971] },
    style: { color: '#0ea5e9', fillOpacity: 0.2, radiusM: 250 },
    assignedTeam: 'Alpha',
    version: 1,
    status: 'active',
    createdBy: ownerId,
    createdAt: 21_000,
  }),
  makeEvent(22, 'annotation.updated', {
    id: annPoly2Id,
    incidentId,
    kind: 'polygon',
    category: 'hazard',
    label: 'Smoke Plume v2 (expanded)',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [77.589, 12.969],
          [77.605, 12.969],
          [77.605, 12.982],
          [77.589, 12.982],
          [77.589, 12.969],
        ],
      ],
    },
    version: 2,
    supersedesId: annPoly1Id,
    status: 'active',
    createdBy: ownerId,
    createdAt: 22_000,
  }),
  makeEvent(23, 'annotation.created', {
    id: annPointId,
    incidentId,
    kind: 'point',
    category: 'person',
    label: 'Unverified bystander',
    geometry: { type: 'Point', coordinates: [77.596, 12.973] },
    version: 1,
    status: 'active',
    createdBy: field1Id,
    createdAt: 23_000,
  }),
  makeEvent(24, 'annotation.removed', {
    annotationId: annPointId,
    removedAt: 24_000,
  }),
  makeEvent(25, 'message.sent', {
    id: msg1Id,
    incidentId,
    from: ownerId,
    audience: { type: 'all' },
    priority: 'urgent',
    requiresAck: true,
    body: 'Evacuate east bay immediately',
    attachments: [],
    context: { annotationId: annPoly2Id },
    clientId,
    createdAt: 25_000,
  }),
  makeEvent(26, 'receipt.updated', {
    messageId: msg1Id,
    participantId: field1Id,
    deliveredAt: 26_000,
  }),
  makeEvent(27, 'receipt.updated', {
    messageId: msg1Id,
    participantId: field1Id,
    readAt: 27_000,
    ackedAt: 27_050,
  }),
  makeEvent(28, 'receipt.updated', {
    messageId: msg1Id,
    participantId: field2Id,
    deliveredAt: 28_000,
    readAt: 28_040,
  }),
  makeEvent(29, 'message.sent', {
    id: msg2Id,
    incidentId,
    from: ownerId,
    audience: { type: 'group', groupId: 'Alpha' },
    priority: 'normal',
    requiresAck: false,
    body: 'Regroup at Staging Area Alpha',
    attachments: [],
    clientId,
    createdAt: 29_000,
  }),
  makeEvent(30, 'receipt.updated', {
    messageId: msg2Id,
    participantId: field1Id,
    readAt: 30_000,
  }),
  makeEvent(31, 'media.shared', {
    incidentId,
    sharedBy: field1Id,
    media: {
      id: mediaId,
      kind: 'photo',
      mime: 'image/jpeg',
      bytes: 204800,
      width: 1280,
      height: 720,
      thumbUrl: '/media/thumb.jpg',
      url: '/media/photo.jpg',
      lat: 12.9725,
      lng: 77.5955,
      capturedAt: 31_000,
    },
  }),
  makeEvent(32, 'live_share.started', {
    shareId,
    participantId: field1Id,
    url: 'https://live.example/share-1',
  }),
  makeEvent(33, 'drone_request.created', {
    id: reqId,
    kind: 'look_at',
    target: { annotationId: annPoly2Id },
    note: 'Check north wall hotspot',
    status: 'open',
    requestedBy: field1Id,
    timestamps: { createdAt: 33_000 },
  }),
  makeEvent(34, 'drone_request.updated', {
    id: reqId,
    kind: 'look_at',
    target: { annotationId: annPoly2Id },
    note: 'Check north wall hotspot',
    status: 'done',
    assignedDroneId: droneId,
    requestedBy: field1Id,
    handledBy: ownerId,
    timestamps: {
      createdAt: 33_000,
      acceptedAt: 33_500,
      startedAt: 33_700,
      completedAt: 34_000,
    },
  }),
  makeEvent(35, 'alert.raised', {
    id: alertId,
    kind: 'drone_low_battery',
    severity: 'warn',
    subject: { droneId },
    message: 'UAV-01 battery at 24%',
    createdAt: 35_000,
  }),
  makeEvent(36, 'alert.resolved', {
    alertId,
    resolvedAt: 36_000,
  }),
  makeEvent(37, 'live_share.stopped', {
    shareId,
    stoppedAt: 37_000,
  }),
  makeEvent(38, 'bookmark.added', {
    bookmarkId,
    timelineAt: 25_000,
    note: 'East bay evacuation ordered',
    createdBy: ownerId,
  }),
  makeEvent(39, 'participant.left', {
    participantId: field2Id,
    leftAt: 39_000,
  }),
  makeEvent(40, 'incident.ended', {
    endedAt: 40_000,
    closedBy: 'Alex Morgan',
  }),
];

describe('incident state reducer', () => {
  it('snapshots buildState over a 40-event lifecycle fixture', () => {
    expect(incidentEventsFixture).toHaveLength(40);
    const state = buildState(incidentEventsFixture);
    expect(state).toMatchSnapshot();
  });

  it('produces identical state when applying the same events twice (idempotency)', () => {
    const once = buildState(incidentEventsFixture);
    const doubled = buildState([...incidentEventsFixture, ...incidentEventsFixture]);
    expect(doubled).toEqual(once);

    let replayed = once;
    for (const event of incidentEventsFixture) {
      const next = reduce(replayed, event);
      expect(next).toBe(replayed);
      replayed = next;
    }
    expect(replayed).toEqual(once);
  });

  it('time-travels with buildState(events, upToRecordedAt)', () => {
    const beforeAll = buildState(incidentEventsFixture, 500);
    expect(beforeAll).toEqual(createInitialState());

    const cutoffSeq17 = incidentEventsFixture[16]!.recordedAt;
    const atSeq17 = buildState(incidentEventsFixture, cutoffSeq17);
    expect(atSeq17.lastSeq).toBe(17);
    expect(Object.keys(atSeq17.annotations)).toHaveLength(0);
    expect(atSeq17.drones[droneId]?.telemetry).toEqual({
      battery: { value: 78, unit: '%', severity: 'ok', capturedAt: 17_000, receivedAt: 17_012 },
      altitudeM: { value: 60, unit: 'm', capturedAt: 16_000, receivedAt: 16_010 },
      speedMps: { value: 9.5, unit: 'm/s', capturedAt: 16_000, receivedAt: 16_010 },
      windMps: {
        value: 7.2,
        unit: 'm/s',
        severity: 'warn',
        capturedAt: 17_000,
        receivedAt: 17_012,
      },
      gimbalPitchDeg: { value: -35, unit: 'deg', capturedAt: 17_000, receivedAt: 17_012 },
    });

    const between22And23 = buildState(
      incidentEventsFixture,
      incidentEventsFixture[21]!.recordedAt + 1,
    );
    expect(between22And23.lastSeq).toBe(22);
    expect(between22And23.annotations[annPoly1Id]?.status).toBe('superseded');
    expect(between22And23.annotations[annPoly2Id]?.status).toBe('active');
    expect(between22And23.annotations[annPointId]).toBeUndefined();

    for (let i = 0; i < incidentEventsFixture.length; i += 1) {
      const target = incidentEventsFixture[i]!;
      expect(buildState(incidentEventsFixture, target.recordedAt)).toEqual(
        buildState(incidentEventsFixture.slice(0, i + 1)),
      );
    }
  });

  it('throws GapError when an event sequence gap occurs', () => {
    const s5 = buildState(incidentEventsFixture.slice(0, 5));
    const seq7 = incidentEventsFixture[6]!;

    expect(() => reduce(s5, seq7)).toThrowError(GapError);
    try {
      reduce(s5, seq7);
    } catch (error) {
      expect(error).toBeInstanceOf(GapError);
      expect((error as GapError).expectedSeq).toBe(6);
      expect((error as GapError).actualSeq).toBe(7);
    }

    expect(() => reduce(createInitialState(), incidentEventsFixture[1]!)).toThrowError(GapError);
    expect(() => buildState([incidentEventsFixture[0]!, incidentEventsFixture[2]!])).toThrowError(
      GapError,
    );
  });

  it('satisfies split-point property: reduce(buildState(events[0..k]), rest...) == buildState(events)', () => {
    const expected = buildState(incidentEventsFixture);

    fc.assert(
      fc.property(fc.integer({ min: 0, max: incidentEventsFixture.length }), (k) => {
        const prefixState = buildState(incidentEventsFixture.slice(0, k));
        const reduced = incidentEventsFixture
          .slice(k)
          .reduce((state, event) => reduce(state, event), prefixState);
        expect(reduced).toEqual(expected);
      }),
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: incidentEventsFixture.length }),
        fc.array(fc.integer({ min: 0, max: incidentEventsFixture.length - 1 }), { maxLength: 8 }),
        (k, dupIndices) => {
          const prefixState = buildState(incidentEventsFixture.slice(0, k));
          let state = prefixState;
          for (const event of incidentEventsFixture.slice(k)) {
            state = reduce(state, event);
            for (const dupIdx of dupIndices) {
              if (dupIdx < state.lastSeq) {
                state = reduce(state, incidentEventsFixture[dupIdx]!);
              }
            }
          }
          expect(state).toEqual(expected);
        },
      ),
    );
  });

  it('contains no Date.now or Math.random in state reducer/selector source files', () => {
    const stateDir = dirname(fileURLToPath(import.meta.url));
    for (const fileName of ['reducer.ts', 'selectors.ts', 'types.ts', 'index.ts']) {
      const source = readFileSync(join(stateDir, fileName), 'utf8');
      expect(source).not.toMatch(/\bDate\.now\b/);
      expect(source).not.toMatch(/\bMath\.random\b/);
    }
  });

  it('ignores unknown future event types with a warning and preserves structural sharing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const s1 = buildState(incidentEventsFixture.slice(0, 6));
      const futureEvent = {
        seq: 7,
        incidentId,
        type: 'future.sensor_ping',
        actor: { kind: 'system', id: 'future' },
        occurredAt: 7_000,
        recordedAt: 7_025,
        prevHash: 'hash-6',
        hash: 'hash-7',
        payload: { reading: 42 },
      } as unknown as IncidentEvent;

      const s2 = reduce(s1, futureEvent);
      expect(s2.lastSeq).toBe(7);
      expect(s2.incident).toBe(s1.incident);
      expect(s2.participants).toBe(s1.participants);
      expect(warnSpy).toHaveBeenCalledTimes(1);

      const s3 = reduce(s2, incidentEventsFixture[7]!);
      expect(s3.lastSeq).toBe(8);
      expect(s3.participants[field1Id]).not.toBe(s2.participants[field1Id]);
      expect(s3.participants[field2Id]).toBe(s2.participants[field2Id]);
      expect(s3.drones).toBe(s2.drones);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('retains newer capturedAt values per telemetry field and position', () => {
    const state = buildState([
      makeEvent(1, 'drone.registered', {
        id: droneId,
        name: 'UAV-01',
        model: 'M30T',
        source: 'sim',
        capabilities: [],
        status: 'flying',
        lastTelemetryAt: 1_000,
      }),
      makeEvent(2, 'drone.telemetry.sampled', {
        droneId,
        capturedAt: 2_000,
        receivedAt: 2_010,
        fields: {
          battery: { value: 80, unit: '%' },
          altitudeM: { value: 50, unit: 'm' },
        },
      }),
      makeEvent(3, 'drone.telemetry.sampled', {
        droneId,
        capturedAt: 1_500,
        receivedAt: 3_010,
        fields: {
          battery: { value: 85, unit: '%' },
          windMps: { value: 4, unit: 'm/s' },
        },
      }),
      makeEvent(4, 'position.sampled', {
        droneId,
        lat: 12.0,
        lng: 77.0,
        capturedAt: 4_000,
        receivedAt: 4_010,
      }),
      makeEvent(5, 'position.sampled', {
        droneId,
        lat: 11.0,
        lng: 76.0,
        capturedAt: 3_000,
        receivedAt: 5_010,
      }),
    ]);

    expect(state.drones[droneId]?.telemetry.battery?.value).toBe(80);
    expect(state.drones[droneId]?.telemetry.battery?.capturedAt).toBe(2_000);
    expect(state.drones[droneId]?.telemetry.windMps?.value).toBe(4);
    expect(state.drones[droneId]?.telemetry.windMps?.capturedAt).toBe(1_500);
    expect(state.drones[droneId]?.position).toMatchObject({
      lat: 12.0,
      lng: 77.0,
      capturedAt: 4_000,
    });
  });
});
