import { describe, expect, it } from 'vitest';
import { formatAge } from './format-age';
import { bearingDeg, haversineMeters, pointInPolygon } from './geo';
import { Priority, priorityByEventType, priorityOf } from './priority';
import { incidentEventSchema } from './schemas/incident-event';
import { incidentSchema } from './schemas/incident';
import { messageSchema } from './schemas/message';
import { positionSchema } from './schemas/position';
import { telemetrySchema } from './schemas/telemetry';

const incidentId = '11111111-1111-4111-8111-111111111111';
const participantId = '22222222-2222-4222-8222-222222222222';
const droneId = '33333333-3333-4333-8333-333333333333';

describe('domain schemas', () => {
  it('parses an active incident and rejects an ended incident with no endedAt', () => {
    const active = incidentSchema.parse({
      id: incidentId,
      title: 'Warehouse fire',
      type: 'fire',
      status: 'active',
      createdAt: 1_000,
      ownerParticipantId: participantId,
      location: { lat: 12.97, lng: 77.59 },
    });
    expect(active.title).toBe('Warehouse fire');
    expect(incidentSchema.safeParse({ ...active, status: 'ended' }).success).toBe(false);
  });

  it('accepts open telemetry fields and rejects a fixed-shape miss', () => {
    const telemetry = telemetrySchema.parse({
      droneId,
      capturedAt: 10,
      receivedAt: 12,
      fields: {
        battery: { value: 0.2, unit: '1', severity: 'warn' },
        mode: { value: 'hover', label: 'Mode' },
        armed: { value: false },
        note: { value: null },
      },
    });
    expect(telemetry.fields.battery?.value).toBe(0.2);
    expect(
      telemetrySchema.safeParse({ ...telemetry, fields: { battery: { value: { bad: true } } } })
        .success,
    ).toBe(false);
  });

  it('requires a position to name a participant or a drone, not both', () => {
    expect(
      positionSchema.safeParse({
        participantId,
        lat: 1,
        lng: 2,
        capturedAt: 1,
        receivedAt: 2,
      }).success,
    ).toBe(true);
    expect(
      positionSchema.safeParse({
        participantId,
        droneId,
        lat: 1,
        lng: 2,
        capturedAt: 1,
        receivedAt: 2,
      }).success,
    ).toBe(false);
  });

  it('rejects a message body over 2000 characters', () => {
    expect(
      messageSchema.safeParse({
        id: incidentId,
        incidentId,
        from: participantId,
        audience: { type: 'all' },
        priority: 'urgent',
        requiresAck: true,
        body: 'x'.repeat(2001),
        attachments: [],
        clientId: droneId,
        createdAt: 5,
      }).success,
    ).toBe(false);
  });

  it('parses a hash-chained incident.created event', () => {
    const event = incidentEventSchema.parse({
      seq: 1,
      incidentId,
      type: 'incident.created',
      actor: { kind: 'participant', id: participantId },
      occurredAt: 1_000,
      recordedAt: 1_010,
      prevHash: '',
      hash: 'abc',
      payload: {
        id: incidentId,
        title: 'Warehouse fire',
        type: 'fire',
        status: 'active',
        createdAt: 1_000,
        ownerParticipantId: participantId,
        location: { lat: 12.97, lng: 77.59 },
      },
    });
    expect(event.type).toBe('incident.created');
    if (event.type === 'incident.created') {
      expect(event.payload.ownerParticipantId).toBe(participantId);
    }
  });
});

describe('priorityOf', () => {
  it('follows the architecture shed order', () => {
    expect(priorityOf('incident.ended')).toBe(Priority.P0);
    expect(priorityOf('receipt.updated')).toBe(Priority.P0);
    expect(priorityOf('message.sent')).toBe(Priority.P1);
    expect(priorityOf('annotation.created')).toBe(Priority.P1);
    expect(priorityOf('alert.raised')).toBe(Priority.P1);
    expect(priorityOf('participant.joined')).toBe(Priority.P1);
    expect(priorityOf('participant.left')).toBe(Priority.P1);
    expect(priorityOf('position.sampled')).toBe(Priority.P2);
    expect(priorityOf('drone.telemetry.sampled')).toBe(Priority.P3);
    expect(priorityOf('media.shared')).toBe(Priority.P4);
    expect(priorityOf('drone.stream.state')).toBe(Priority.P5);
    expect(Object.keys(priorityByEventType)).toHaveLength(35);
  });

  it('keeps urgent messages at P0 and video frames at P5', () => {
    const urgent = incidentEventSchema.parse({
      seq: 2,
      incidentId,
      type: 'message.sent',
      actor: { kind: 'participant', id: participantId },
      occurredAt: 2_000,
      recordedAt: 2_010,
      prevHash: 'abc',
      hash: 'def',
      payload: {
        id: incidentId,
        incidentId,
        from: participantId,
        audience: { type: 'all' },
        priority: 'urgent',
        requiresAck: true,
        body: 'Evacuate the north wall',
        attachments: [],
        clientId: droneId,
        createdAt: 2_000,
      },
    });

    expect(priorityOf('incident.ended')).toBe(Priority.P0);
    expect(priorityOf(urgent)).toBe(Priority.P0);
    expect(priorityOf('drone.stream.state')).toBe(Priority.P5);

    const eventTypes = incidentEventSchema.options.map((option) => option.shape.type.value);
    expect(eventTypes).toHaveLength(35);
    for (const eventType of eventTypes) {
      expect(priorityOf(eventType)).toBe(priorityByEventType[eventType]);
    }
  });
});

describe('geo and age', () => {
  it('measures a degree of longitude at the equator', () => {
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(0);
    const actual = haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 1 });
    const expected = 111_195;
    expect(Math.abs(actual - expected) / expected).toBeLessThan(0.01);
  });

  it('is within 1% of the Cambridge to Paris distance', () => {
    const actual = haversineMeters({ lat: 52.205, lng: 0.119 }, { lat: 48.857, lng: 2.351 });
    const expected = 404_279;
    expect(Math.abs(actual - expected) / expected).toBeLessThan(0.01);
  });

  it('bears north and east', () => {
    expect(bearingDeg({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(0, 5);
    expect(bearingDeg({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(90, 5);
  });

  it('tests a point against a polygon', () => {
    const square = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
          [-1, -1],
        ],
      ],
    };
    expect(pointInPolygon({ lat: 0, lng: 0 }, square)).toBe(true);
    expect(pointInPolygon({ lat: 2, lng: 2 }, square)).toBe(false);
    expect(pointInPolygon({ lat: 1, lng: 0 }, square)).toBe(true);
    expect(pointInPolygon({ lat: 1, lng: 1 }, square)).toBe(true);
    expect(pointInPolygon({ lat: 1.001, lng: 0 }, square)).toBe(false);
  });

  it('formats an age in compact units', () => {
    expect(formatAge(0)).toBe('0s');
    expect(formatAge(1_500)).toBe('1s');
    expect(formatAge(60_000)).toBe('1m');
    expect(formatAge(3_600_000)).toBe('1h');
    expect(formatAge(86_400_000)).toBe('1d');
    expect(formatAge(-5)).toBe('0s');
  });
});
