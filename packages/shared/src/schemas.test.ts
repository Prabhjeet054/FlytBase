import { describe, expect, it } from 'vitest';
import { alertSchema } from './schemas/alert';
import { annotationSchema, annotationSubmitPayloadSchema } from './schemas/annotation';
import { droneSchema } from './schemas/drone';
import { droneRequestSchema, droneRequestTargetSchema } from './schemas/drone-request';
import { actorSchema, eventEnvelopeSchema, incidentEventSchema } from './schemas/incident-event';
import { incidentSchema } from './schemas/incident';
import { mediaRefSchema } from './schemas/media';
import { audienceSchema, messageSchema } from './schemas/message';
import { participantSchema } from './schemas/participant';
import { positionSchema } from './schemas/position';
import { latLngSchema } from './schemas/primitives';
import { receiptSchema } from './schemas/receipt';
import {
  bookmarkAddPayloadSchema,
  droneRequestSubmitPayloadSchema,
  handoverSubmitPayloadSchema,
  liveShareStartPayloadSchema,
  liveShareStopPayloadSchema,
  messageSendPayloadSchema,
  positionSamplePayloadSchema,
  receiptUpdatePayloadSchema,
  sessionErrorPayloadSchema,
  sessionJoinPayloadSchema,
  sessionReadyPayloadSchema,
} from './schemas/socket';
import { telemetrySchema, telemetryValueSchema } from './schemas/telemetry';
import {
  geometrySchema,
  lineStringGeometrySchema,
  pointGeometrySchema,
  polygonGeometrySchema,
} from './schemas/geometry';

const incidentId = '11111111-1111-4111-8111-111111111111';
const participantId = '22222222-2222-4222-8222-222222222222';
const droneId = '33333333-3333-4333-8333-333333333333';
const messageId = '44444444-4444-4444-8444-444444444444';
const mediaId = '55555555-5555-4555-8555-555555555555';
const annotationId = '66666666-6666-4666-8666-666666666666';
const requestId = '77777777-7777-4777-8777-777777777777';
const alertId = '88888888-8888-4888-8888-888888888888';
const clientId = '99999999-9999-4999-8999-999999999999';
const shareId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const point = { type: 'Point' as const, coordinates: [77.59, 12.97] };
const line = {
  type: 'LineString' as const,
  coordinates: [
    [0, 0],
    [1, 1],
  ],
};
const polygon = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ],
};

const incident = {
  id: incidentId,
  title: 'Warehouse fire',
  type: 'fire' as const,
  status: 'active' as const,
  createdAt: 1_000,
  ownerParticipantId: participantId,
  location: { lat: 12.97, lng: 77.59 },
};

const participant = {
  id: participantId,
  incidentId,
  displayName: 'Ada',
  organization: 'City Fire',
  role: 'field' as const,
  team: 'Crew 2',
  joinedAt: 1_000,
  deviceKind: 'phone' as const,
  lastSeenAt: 1_100,
};

const media = {
  id: mediaId,
  kind: 'photo' as const,
  mime: 'image/jpeg',
  bytes: 1200,
  thumbUrl: '/thumb.jpg',
  url: '/photo.jpg',
  capturedAt: 1_000,
};

const annotation = {
  id: annotationId,
  incidentId,
  kind: 'point' as const,
  category: 'hazard' as const,
  label: 'Downed wire',
  geometry: point,
  version: 1,
  status: 'active' as const,
  createdBy: participantId,
  createdAt: 1_000,
};

const message = {
  id: messageId,
  incidentId,
  from: participantId,
  audience: { type: 'all' as const },
  priority: 'normal' as const,
  requiresAck: false,
  body: 'North stair is clear',
  attachments: [],
  clientId,
  createdAt: 1_000,
};

function without(value: Record<string, unknown>, field: string): Record<string, unknown> {
  const copy = { ...value };
  delete copy[field];
  return copy;
}

const cases: Array<{
  name: string;
  schema: { safeParse: (value: unknown) => { success: boolean } };
  valid: Record<string, unknown>;
  field: string;
  wrong: unknown;
}> = [
  { name: 'incident', schema: incidentSchema, valid: incident, field: 'title', wrong: 4 },
  {
    name: 'participant',
    schema: participantSchema,
    valid: participant,
    field: 'displayName',
    wrong: 4,
  },
  {
    name: 'position',
    schema: positionSchema,
    valid: { participantId, lat: 12.97, lng: 77.59, capturedAt: 1, receivedAt: 2 },
    field: 'lat',
    wrong: 'north',
  },
  {
    name: 'drone',
    schema: droneSchema,
    valid: {
      id: droneId,
      name: 'Eye',
      model: 'M30',
      source: 'sim.dji',
      capabilities: ['zoom'],
      status: 'airborne',
      lastTelemetryAt: 5,
    },
    field: 'name',
    wrong: 4,
  },
  {
    name: 'telemetry',
    schema: telemetrySchema,
    valid: { droneId, capturedAt: 1, receivedAt: 2, fields: {} },
    field: 'fields',
    wrong: [],
  },
  {
    name: 'telemetry value',
    schema: telemetryValueSchema,
    valid: { value: 1, unit: 'm' },
    field: 'value',
    wrong: { nested: true },
  },
  { name: 'annotation', schema: annotationSchema, valid: annotation, field: 'kind', wrong: 4 },
  { name: 'message', schema: messageSchema, valid: message, field: 'body', wrong: 4 },
  {
    name: 'receipt',
    schema: receiptSchema,
    valid: { messageId, participantId },
    field: 'messageId',
    wrong: 4,
  },
  { name: 'media', schema: mediaRefSchema, valid: media, field: 'mime', wrong: 4 },
  {
    name: 'drone request',
    schema: droneRequestSchema,
    valid: {
      id: requestId,
      kind: 'look_at',
      target: { lat: 1, lng: 2 },
      note: 'Window three',
      status: 'open',
      requestedBy: participantId,
      timestamps: { createdAt: 1 },
    },
    field: 'kind',
    wrong: 4,
  },
  {
    name: 'alert',
    schema: alertSchema,
    valid: {
      id: alertId,
      kind: 'custom',
      severity: 'warn',
      subject: { droneId },
      message: 'Battery low',
      createdAt: 1,
    },
    field: 'message',
    wrong: 4,
  },
  { name: 'latLng', schema: latLngSchema, valid: { lat: 1, lng: 2 }, field: 'lat', wrong: '1' },
  {
    name: 'actor',
    schema: actorSchema,
    valid: { kind: 'system', id: 'clock' },
    field: 'kind',
    wrong: 4,
  },
  {
    name: 'event envelope',
    schema: eventEnvelopeSchema,
    valid: {
      seq: 1,
      incidentId,
      actor: { kind: 'system', id: 'clock' },
      occurredAt: 1,
      recordedAt: 2,
      prevHash: '',
      hash: 'abc',
    },
    field: 'hash',
    wrong: 4,
  },
  {
    name: 'point geometry',
    schema: pointGeometrySchema,
    valid: point,
    field: 'coordinates',
    wrong: '0,0',
  },
  { name: 'line geometry', schema: lineStringGeometrySchema, valid: line, field: 'type', wrong: 4 },
  {
    name: 'polygon geometry',
    schema: polygonGeometrySchema,
    valid: polygon,
    field: 'coordinates',
    wrong: point.coordinates,
  },
  { name: 'geometry', schema: geometrySchema, valid: point, field: 'type', wrong: 4 },
  {
    name: 'incident event',
    schema: incidentEventSchema,
    valid: {
      seq: 1,
      incidentId,
      type: 'incident.created',
      actor: { kind: 'participant', id: participantId },
      occurredAt: 1_000,
      recordedAt: 1_010,
      prevHash: '',
      hash: 'abc',
      payload: incident,
    },
    field: 'seq',
    wrong: '1',
  },
  {
    name: 'session join',
    schema: sessionJoinPayloadSchema,
    valid: { displayName: 'Ada', organization: 'City Fire', deviceKind: 'phone', clientId },
    field: 'displayName',
    wrong: 4,
  },
  {
    name: 'position sample',
    schema: positionSamplePayloadSchema,
    valid: { participantId, lat: 1, lng: 2, capturedAt: 1 },
    field: 'capturedAt',
    wrong: 'now',
  },
  {
    name: 'message send',
    schema: messageSendPayloadSchema,
    valid: {
      audience: { type: 'all' },
      priority: 'normal',
      requiresAck: false,
      body: 'hi',
      attachments: [],
      clientId,
    },
    field: 'body',
    wrong: 4,
  },
  {
    name: 'receipt update',
    schema: receiptUpdatePayloadSchema,
    valid: { messageId, ackedAt: 5 },
    field: 'messageId',
    wrong: 4,
  },
  {
    name: 'annotation submit',
    schema: annotationSubmitPayloadSchema,
    valid: {
      kind: 'circle',
      category: 'no_go',
      label: 'Collapse',
      geometry: point,
      style: { radiusM: 30 },
    },
    field: 'kind',
    wrong: 4,
  },
  {
    name: 'drone request submit',
    schema: droneRequestSubmitPayloadSchema,
    valid: { kind: 'follow', target: { participantId }, note: '', clientId },
    field: 'clientId',
    wrong: 4,
  },
  {
    name: 'live share start',
    schema: liveShareStartPayloadSchema,
    valid: { clientId },
    field: 'clientId',
    wrong: 4,
  },
  {
    name: 'live share stop',
    schema: liveShareStopPayloadSchema,
    valid: { shareId },
    field: 'shareId',
    wrong: 4,
  },
  {
    name: 'bookmark',
    schema: bookmarkAddPayloadSchema,
    valid: { timelineAt: 10, clientId },
    field: 'timelineAt',
    wrong: '10',
  },
  {
    name: 'handover',
    schema: handoverSubmitPayloadSchema,
    valid: { note: 'Hold the east door', clientId },
    field: 'note',
    wrong: 4,
  },
  {
    name: 'session ready',
    schema: sessionReadyPayloadSchema,
    valid: { participantId, incidentId, seq: 0 },
    field: 'seq',
    wrong: '0',
  },
  {
    name: 'session error',
    schema: sessionErrorPayloadSchema,
    valid: { code: 'closed', message: 'Incident ended' },
    field: 'code',
    wrong: 4,
  },
];

describe('schemas', () => {
  it.each(cases)(
    '$name accepts a valid example and rejects a missing field and a wrong type',
    ({ schema, valid, field, wrong }) => {
      expect(schema.safeParse(valid).success).toBe(true);
      expect(schema.safeParse(without(valid, field)).success).toBe(false);
      expect(schema.safeParse({ ...valid, [field]: wrong }).success).toBe(false);
    },
  );

  it('accepts a drone position as well as a participant position', () => {
    expect(
      positionSchema.safeParse({ droneId, lat: 1, lng: 2, capturedAt: 1, receivedAt: 2 }).success,
    ).toBe(true);
  });

  it('accepts arbitrary telemetry field names and scalar values', () => {
    const parsed = telemetrySchema.parse({
      droneId,
      capturedAt: 10,
      receivedAt: 12,
      fields: {
        'gimbal.pitch': { value: -12.5, unit: 'deg', label: 'Pitch', severity: 'ok' },
        'gimbal.mode': { value: 'follow' },
        armed: { value: false },
        'payload.released': { value: null },
      },
    });
    expect(parsed.fields['gimbal.pitch']?.value).toBe(-12.5);
    expect(parsed.fields['gimbal.mode']?.value).toBe('follow');
    expect(parsed.fields.armed?.value).toBe(false);
    expect(parsed.fields['payload.released']?.value).toBeNull();
  });

  it('rejects a message body over 2000 characters and accepts 2000', () => {
    expect(messageSchema.safeParse({ ...message, body: 'x'.repeat(2000) }).success).toBe(true);
    expect(messageSchema.safeParse({ ...message, body: 'x'.repeat(2001) }).success).toBe(false);
  });

  it('validates all four audience variants', () => {
    expect(audienceSchema.parse({ type: 'all' })).toEqual({ type: 'all' });
    expect(audienceSchema.parse({ type: 'direct', participantIds: [participantId] }).type).toBe(
      'direct',
    );
    expect(audienceSchema.parse({ type: 'group', groupId: 'crew-2' }).type).toBe('group');
    expect(audienceSchema.parse({ type: 'area', annotationId }).type).toBe('area');
    expect(audienceSchema.safeParse({ type: 'direct' }).success).toBe(false);
    expect(audienceSchema.safeParse({ type: 'group', groupId: 2 }).success).toBe(false);
    expect(audienceSchema.safeParse({ type: 'area' }).success).toBe(false);
    expect(audienceSchema.safeParse({ type: 'everyone' }).success).toBe(false);
  });

  it('accepts each drone-request target', () => {
    expect(droneRequestTargetSchema.safeParse({ lat: 1, lng: 2 }).success).toBe(true);
    expect(droneRequestTargetSchema.safeParse({ annotationId }).success).toBe(true);
    expect(droneRequestTargetSchema.safeParse({ participantId }).success).toBe(true);
    expect(droneRequestTargetSchema.safeParse({ lat: '1' }).success).toBe(false);
    expect(droneRequestTargetSchema.safeParse({}).success).toBe(false);
  });
});
