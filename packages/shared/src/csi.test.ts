import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CSI_VERSION,
  CSI_VIDEO_HEADER_BYTES,
  buildState,
  computeDroneFreshness,
  csiDroneDetectionSchema,
  csiDroneEventSchema,
  csiDroneRegisterSchema,
  csiDroneTelemetrySchema,
  csiDroneUnregisterSchema,
  csiServerAckSchema,
  csiServerRequestNotifySchema,
  csiServerToSimMessageSchema,
  csiSimHelloSchema,
  csiSimToServerMessageSchema,
  decodeCsiVideoFrame,
  encodeCsiVideoFrame,
  type IncidentEvent,
} from './index.js';

const droneId = '33333333-3333-4333-8333-333333333301';
const incidentId = '11111111-1111-4111-8111-111111111111';

describe('CSI/1 schemas and binary framing', () => {
  it('validates all simulator-to-server JSON messages and open-ended telemetry fields', () => {
    expect(
      csiSimHelloSchema.parse({
        type: 'sim.hello',
        messageId: 'h-1',
        simulatorId: 'sim-01',
        version: CSI_VERSION,
        name: 'North Valley Sim',
      }),
    ).toMatchObject({ simulatorId: 'sim-01', version: 'csi/1' });

    expect(
      csiDroneRegisterSchema.parse({
        type: 'drone.register',
        droneId,
        name: 'Matrice 350 #1',
        model: 'M350 RTK',
        capabilities: ['video.rgb', 'video.thermal', 'gimbal', 'spotlight'],
        streams: [
          {
            streamId: 'rgb-main',
            kind: 'rgb',
            width: 1280,
            height: 720,
            fovHDeg: 82,
            fovVDeg: 52,
          },
        ],
      }),
    ).toMatchObject({ droneId });

    const telemetry = csiDroneTelemetrySchema.parse({
      type: 'drone.telemetry',
      droneId,
      capturedAt: 1_700_000_000_000,
      position: { lat: 37.4, lng: -121.9, altM: 82, headingDeg: 90 },
      camera: { streamId: 'rgb-main', gimbalPitchDeg: -45, gimbalYawDeg: 10, zoom: 4 },
      fields: {
        battery: { value: 77, unit: '%', label: 'Battery', severity: 'ok' },
        customLidarRangeM: { value: 41.2, unit: 'm', label: 'LiDAR Range' },
        payloadTempC: { value: 68.5, unit: 'C', severity: 'warn' },
      },
    });
    expect(Object.keys(telemetry.fields)).toEqual(['battery', 'customLidarRangeM', 'payloadTempC']);

    expect(
      csiDroneEventSchema.parse({
        type: 'drone.event',
        droneId,
        capturedAt: 1_700_000_001_000,
        kind: 'custom_vendor_warning',
        severity: 'warn',
        message: 'Propeller RPM variance',
        data: { motorIndex: 3 },
      }),
    ).toMatchObject({ kind: 'custom_vendor_warning' });

    expect(
      csiDroneDetectionSchema.parse({
        type: 'drone.detection',
        droneId,
        capturedAt: 1_700_000_002_000,
        streamId: 'rgb-main',
        label: 'hotspot',
        confidence: 0.92,
        lat: 37.41,
        lng: -121.91,
        bbox: { x: 10, y: 20, width: 100, height: 80 },
      }),
    ).toMatchObject({ label: 'hotspot', confidence: 0.92 });

    expect(
      csiDroneUnregisterSchema.parse({
        type: 'drone.unregister',
        droneId,
      }),
    ).toMatchObject({ droneId });

    expect(
      csiSimToServerMessageSchema.safeParse({
        type: 'sim.hello',
        simulatorId: 'sim',
        version: 'csi/99',
        name: 'bad',
      }).success,
    ).toBe(false);
  });

  it('validates server-to-simulator ack and request notify payloads', () => {
    expect(
      csiServerAckSchema.parse({
        type: 'server.ack',
        ackType: 'drone.register',
        messageId: 'm-1',
        droneId,
        ok: true,
        serverTime: 1_700_000_000_000,
      }),
    ).toMatchObject({ ok: true });

    expect(
      csiServerRequestNotifySchema.parse({
        type: 'server.request.notify',
        incidentId,
        requestId: '44444444-4444-4444-8444-444444444401',
        kind: 'look_at',
        target: { lat: 37.4, lng: -121.9 },
        note: 'Inspect north flank',
        createdAt: 1_700_000_000_000,
      }),
    ).toMatchObject({ kind: 'look_at' });
  });

  it('encodes and decodes binary video frames with an exact 64-byte header', () => {
    const jpegPayload = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const header = {
      droneId,
      streamId: 'rgb-main',
      frameNo: 42,
      capturedAt: 1_796_226_000_123,
      width: 1280,
      height: 720,
      mime: 'image/jpeg',
    };

    const frame = encodeCsiVideoFrame(header, jpegPayload);
    expect(frame.byteLength).toBe(CSI_VIDEO_HEADER_BYTES + jpegPayload.byteLength);

    const decoded = decodeCsiVideoFrame(frame);
    expect(decoded.header).toEqual(header);
    expect(Array.from(decoded.payload)).toEqual(Array.from(jpegPayload));

    expect(() => decodeCsiVideoFrame(frame.subarray(0, 64))).toThrow(/truncated/i);
    const badMagic = new Uint8Array(frame);
    badMagic[0] = 0x58;
    expect(() => decodeCsiVideoFrame(badMagic)).toThrow(/magic/i);
  });

  it('marks drone telemetry/position/video as Disconnected when link_lost event is reduced', () => {
    const t0 = 1_700_000_000_000;
    const events: IncidentEvent[] = [
      {
        seq: 1,
        incidentId,
        type: 'drone.registered',
        actor: { kind: 'system', id: 'csi' },
        occurredAt: t0,
        recordedAt: t0,
        prevHash: '',
        hash: 'h1',
        payload: {
          id: droneId,
          name: 'UAV-1',
          model: 'M350',
          source: 'csi',
          capabilities: ['video.rgb'],
          status: 'connected',
          lastTelemetryAt: t0,
        },
      },
      {
        seq: 2,
        incidentId,
        type: 'drone.telemetry.sampled',
        actor: { kind: 'system', id: 'csi' },
        occurredAt: t0 + 100,
        recordedAt: t0 + 100,
        prevHash: 'h1',
        hash: 'h2',
        payload: {
          droneId,
          capturedAt: t0 + 100,
          receivedAt: t0 + 100,
          fields: { unknownSensor: { value: 99, unit: 'ppm' } },
        },
      },
      {
        seq: 3,
        incidentId,
        type: 'drone.stream.state',
        actor: { kind: 'system', id: 'csi' },
        occurredAt: t0 + 5_100,
        recordedAt: t0 + 5_100,
        prevHash: 'h2',
        hash: 'h3',
        payload: { droneId, state: 'disconnected' },
      },
      {
        seq: 4,
        incidentId,
        type: 'drone.event',
        actor: { kind: 'system', id: 'csi' },
        occurredAt: t0 + 5_100,
        recordedAt: t0 + 5_100,
        prevHash: 'h3',
        hash: 'h4',
        payload: { droneId, name: 'link_lost', detail: 'No telemetry for 5s' },
      },
    ];

    const state = buildState(events);
    const freshness = computeDroneFreshness(state.drones[droneId], {
      now: t0 + 5_200,
      viewerConnected: true,
    });
    expect(state.drones[droneId]?.status).toBe('disconnected');
    expect(freshness.telemetryFields.unknownSensor?.state).toBe('disconnected');
    expect(freshness.video.state).toBe('disconnected');
  });

  it('parses and validates every JSON code block example from docs/SIMULATOR_INTERFACE.md and rejects malformed ones', () => {
    const specPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../docs/SIMULATOR_INTERFACE.md',
    );
    const markdown = readFileSync(specPath, 'utf8');
    const jsonBlocks = Array.from(markdown.matchAll(/```json\n([\s\S]*?)\n```/g), (m) => m[1]!);
    expect(jsonBlocks.length).toBeGreaterThanOrEqual(8);

    const parsedExamples = jsonBlocks.map((block) => JSON.parse(block) as { type: string });
    const simExamples = parsedExamples.filter((msg) => !msg.type.startsWith('server.'));
    const serverExamples = parsedExamples.filter((msg) => msg.type.startsWith('server.'));

    expect(simExamples.map((m) => m.type)).toEqual([
      'sim.hello',
      'drone.register',
      'drone.telemetry',
      'drone.event',
      'drone.detection',
      'drone.unregister',
    ]);
    expect(serverExamples.map((m) => m.type)).toEqual(['server.ack', 'server.request.notify']);

    for (const example of simExamples) {
      expect(csiSimToServerMessageSchema.safeParse(example).success).toBe(true);
    }
    for (const example of serverExamples) {
      expect(csiServerToSimMessageSchema.safeParse(example).success).toBe(true);
    }

    // Mutate examples into malformed payloads and confirm rejection
    expect(
      csiSimToServerMessageSchema.safeParse({ ...simExamples[0], version: 'csi/0' }).success,
    ).toBe(false);
    expect(
      csiSimToServerMessageSchema.safeParse({ ...simExamples[1], droneId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      csiSimToServerMessageSchema.safeParse({
        ...simExamples[2],
        position: { lat: 95, lng: 0, altM: 10, headingDeg: 0 },
      }).success,
    ).toBe(false);
    expect(
      csiSimToServerMessageSchema.safeParse({
        ...simExamples[4],
        confidence: 1.5,
      }).success,
    ).toBe(false);
    expect(
      csiServerToSimMessageSchema.safeParse({
        ...serverExamples[1],
        kind: 'fly_to_moon',
      }).success,
    ).toBe(false);
  });
});
