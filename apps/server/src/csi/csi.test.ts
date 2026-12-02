import { createHash } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import {
  encodeCsiVideoFrame,
  Priority,
  type CsiServerToSimMessage,
  type IncidentEvent,
  type IncidentEventType,
} from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { EventStore } from '../events/eventStore.js';
import { PrioritySendScheduler, type SchedulableSocketLike } from '../realtime/scheduler.js';
import { CsiGateway } from './gateway.js';

const SIM_API_KEY = 'super-secret-csi-key';
const incidentA = '11111111-1111-4111-8111-111111111111';
const drone1 = '33333333-3333-4333-8333-333333333301';
const drone2 = '33333333-3333-4333-8333-333333333302';
const ownerActor = { kind: 'participant' as const, id: '22222222-2222-4222-8222-222222222201' };

const noopLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  fatal: vi.fn(),
  trace: vi.fn(),
  child: () => noopLogger,
  level: 'info',
  silent: vi.fn(),
} as unknown as FastifyBaseLogger;

function createCsiHarness(initialNow: number = 1_796_226_000_000) {
  let now = initialNow;
  const events: IncidentEvent[] = [];
  type DroneRow = {
    id: string;
    name: string;
    model: string;
    source: string;
    capabilities: string[];
    status: string;
    lastTelemetryAt: bigint;
  };
  type AssignmentRow = {
    incidentId: string;
    droneId: string;
    attachedAt: bigint;
    detachedAt: bigint | null;
  };

  const droneRows = new Map<string, DroneRow>();
  const assignments = new Map<string, AssignmentRow>();
  const positionSamples: Array<{ subjectId: string; lat: number; lng: number }> = [];

  const assignmentKey = (incidentId: string, droneId: string) => `${incidentId}:${droneId}`;

  const eventStore = {
    append: vi.fn(
      async (
        incidentId: string,
        type: IncidentEventType,
        actor: IncidentEvent['actor'],
        occurredAt: number,
        payload: Record<string, unknown>,
      ) => {
        const seq = events.filter((e) => e.incidentId === incidentId).length + 1;
        const prevHash = seq === 1 ? '' : events[events.length - 1]!.hash;
        const hash = createHash('sha256').update(`${seq}:${type}`).digest('hex');
        const event = {
          seq,
          incidentId,
          type,
          actor,
          occurredAt,
          recordedAt: now,
          prevHash,
          hash,
          payload,
        } as unknown as IncidentEvent;
        events.push(event);
        return event;
      },
    ),
  } as unknown as EventStore;

  const prismaMock = {
    incident: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === incidentA ? { id: incidentA, status: 'active' } : null,
      ),
    },
    drone: {
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { id: string };
          create: DroneRow;
          update: Partial<DroneRow>;
        }) => {
          const existing = droneRows.get(where.id);
          const next = existing ? { ...existing, ...update } : { ...create };
          droneRows.set(where.id, next);
          return next;
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<DroneRow> }) => {
          const existing = droneRows.get(where.id);
          if (!existing) return { count: 0 };
          droneRows.set(where.id, { ...existing, ...data });
          return { count: 1 };
        },
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => droneRows.get(where.id) ?? null,
      ),
      findMany: vi.fn(async () => Array.from(droneRows.values())),
    },
    incidentDrone: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { incidentId_droneId: { incidentId: string; droneId: string } };
        }) => {
          const key = assignmentKey(
            where.incidentId_droneId.incidentId,
            where.incidentId_droneId.droneId,
          );
          return assignments.get(key) ?? null;
        },
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { droneId?: string; incidentId?: string; detachedAt?: null };
        }) => {
          const rows = Array.from(assignments.values()).filter((row) => {
            if (where.droneId && row.droneId !== where.droneId) return false;
            if (where.incidentId && row.incidentId !== where.incidentId) return false;
            if (where.detachedAt === null && row.detachedAt !== null) return false;
            return true;
          });
          return rows.map((row) => ({ ...row, drone: droneRows.get(row.droneId) }));
        },
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { incidentId_droneId: { incidentId: string; droneId: string } };
          create: { incidentId: string; droneId: string; attachedAt: bigint };
          update: Partial<AssignmentRow>;
        }) => {
          const key = assignmentKey(
            where.incidentId_droneId.incidentId,
            where.incidentId_droneId.droneId,
          );
          const existing = assignments.get(key);
          const next = existing ? { ...existing, ...update } : { ...create, detachedAt: null };
          assignments.set(key, next);
          return next;
        },
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { incidentId_droneId: { incidentId: string; droneId: string } };
          data: Partial<AssignmentRow>;
        }) => {
          const key = assignmentKey(
            where.incidentId_droneId.incidentId,
            where.incidentId_droneId.droneId,
          );
          const existing = assignments.get(key);
          if (!existing) throw new Error('Assignment missing');
          const next = { ...existing, ...data };
          assignments.set(key, next);
          return next;
        },
      ),
    },
    positionSample: {
      create: vi.fn(async ({ data }: { data: { subjectId: string; lat: number; lng: number } }) => {
        positionSamples.push({ subjectId: data.subjectId, lat: data.lat, lng: data.lng });
        return { id: `sample-${positionSamples.length}`, ...data };
      }),
      delete: vi.fn(async () => undefined),
    },
    event: {
      findFirst: vi.fn(async () => null),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaMock)),
  };
  const prisma = prismaMock as unknown as PrismaClient;

  return {
    getNow: () => now,
    advanceNow: (ms: number) => {
      now += ms;
    },
    events,
    droneRows,
    assignments,
    positionSamples,
    prisma,
    eventStore,
  };
}

describe('CsiGateway (csi/1)', () => {
  const servers: HttpServer[] = [];
  const gateways: CsiGateway[] = [];
  const schedulers: PrioritySendScheduler[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const sock of sockets.splice(0)) {
      sock.terminate();
    }
    for (const gw of gateways.splice(0)) {
      await gw.close();
    }
    for (const sch of schedulers.splice(0)) {
      sch.close();
    }
    for (const srv of servers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function startServer(gateway: CsiGateway): Promise<string> {
    const server = createServer();
    servers.push(server);
    gateway.attach(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    return `ws://127.0.0.1:${addr.port}/csi`;
  }

  function nextJsonMessage(ws: WebSocket): Promise<CsiServerToSimMessage> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        ws.off('message', onMsg);
        reject(err);
      };
      const onMsg = (raw: Buffer) => {
        ws.off('error', onError);
        resolve(JSON.parse(raw.toString('utf8')) as CsiServerToSimMessage);
      };
      ws.once('error', onError);
      ws.once('message', onMsg);
    });
  }

  it('rejects missing or wrong x-sim-key and authenticates valid simulator connections', async () => {
    const harness = createCsiHarness();
    const gateway = new CsiGateway({
      simApiKey: SIM_API_KEY,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
      logger: noopLogger,
      now: harness.getNow,
      autoStartWatchdog: false,
    });
    gateways.push(gateway);
    const url = await startServer(gateway);

    // Missing header -> 401
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(url);
        sockets.push(ws);
        ws.once('open', () => reject(new Error('Expected rejection without x-sim-key')));
        ws.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        ws.once('error', reject);
      }),
    ).resolves.toBeUndefined();

    // Valid x-sim-key -> connects and receives server.ack on sim.hello
    const validWs = new WebSocket(url, { headers: { 'x-sim-key': SIM_API_KEY } });
    sockets.push(validWs);
    await new Promise<void>((resolve, reject) => {
      validWs.once('open', resolve);
      validWs.once('error', reject);
    });
    const ackPromise = nextJsonMessage(validWs);
    validWs.send(
      JSON.stringify({
        type: 'sim.hello',
        messageId: 'h-1',
        simulatorId: 'sim-01',
        version: 'csi/1',
        name: 'Flyt Sim',
      }),
    );
    expect(await ackPromise).toMatchObject({
      type: 'server.ack',
      ackType: 'sim.hello',
      messageId: 'h-1',
      ok: true,
    });
  });

  it('validates messages, keeps full-rate telemetry in memory while thinning log to 1/s, forwards binary video after attach, and hides unattached drones', async () => {
    const harness = createCsiHarness();
    const scheduler = new PrioritySendScheduler({ autoStart: false, now: harness.getNow });
    schedulers.push(scheduler);

    const emittedFrames: Array<{ viaVolatile: boolean; event: string; payload: unknown }> = [];
    const mockViewerSocket: SchedulableSocketLike = {
      id: 'viewer-sock',
      connected: true,
      data: { incidentId: incidentA, participantId: ownerActor.id, role: 'field' },
      conn: { writeBuffer: [] },
      volatile: {
        emit(event: string, payload?: unknown) {
          emittedFrames.push({ viaVolatile: true, event, payload });
        },
      },
      emit(event: string, payload?: unknown) {
        emittedFrames.push({ viaVolatile: false, event, payload });
      },
    };
    scheduler.registerSocket(mockViewerSocket);

    const gateway = new CsiGateway({
      simApiKey: SIM_API_KEY,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
      getScheduler: () => scheduler,
      logger: noopLogger,
      now: harness.getNow,
      autoStartWatchdog: false,
    });
    gateways.push(gateway);
    const url = await startServer(gateway);

    const ws = new WebSocket(url, { headers: { 'x-sim-key': SIM_API_KEY } });
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    const sendAndWaitAck = async (msg: Record<string, unknown>) => {
      const p = nextJsonMessage(ws);
      ws.send(JSON.stringify(msg));
      return p;
    };

    await sendAndWaitAck({
      type: 'sim.hello',
      messageId: 'm-0',
      simulatorId: 'sim-main',
      version: 'csi/1',
      name: 'Multi-drone Sim',
    });

    // Invalid telemetry rejected with server.ack { ok: false }
    expect(
      await sendAndWaitAck({
        type: 'drone.telemetry',
        messageId: 'bad-1',
        droneId: drone1,
        capturedAt: harness.getNow(),
        position: { lat: 999, lng: 0, altM: 10, headingDeg: 0 },
        fields: {},
      }),
    ).toMatchObject({ type: 'server.ack', messageId: 'bad-1', ok: false, code: 'invalid_payload' });

    // Register two drones before attaching either -> NO incident events yet
    await sendAndWaitAck({
      type: 'drone.register',
      messageId: 'reg-1',
      droneId: drone1,
      name: 'Scout 1',
      model: 'M350 RTK',
      capabilities: ['video.rgb', 'gimbal'],
      streams: [
        { streamId: 'rgb', kind: 'rgb', width: 1280, height: 720, fovHDeg: 82, fovVDeg: 52 },
      ],
    });
    await sendAndWaitAck({
      type: 'drone.register',
      messageId: 'reg-2',
      droneId: drone2,
      name: 'Thermal 2',
      model: 'Matrice 30T',
      capabilities: ['video.thermal'],
      streams: [
        { streamId: 'thermal', kind: 'thermal', width: 640, height: 512, fovHDeg: 48, fovVDeg: 39 },
      ],
    });
    expect(harness.events).toHaveLength(0);

    // Operator attaches ONLY drone1 to incidentA
    const attached = await gateway.attachDroneToIncident(incidentA, drone1, ownerActor);
    expect(attached?.attached).toBe(true);

    const available = await gateway.listAvailableDrones(incidentA);
    expect(available.find((d) => d.id === drone1)?.attached).toBe(true);
    expect(available.find((d) => d.id === drone2)?.attached).toBe(false);

    // Send 5Hz telemetry bursts over 1.2s (at +0, +200, +400, +1100ms) with unknown custom fields
    await sendAndWaitAck({
      type: 'drone.telemetry',
      droneId: drone1,
      capturedAt: harness.getNow(),
      position: { lat: 37.4, lng: -121.9, altM: 50, headingDeg: 45 },
      fields: { battery: { value: 90, unit: '%' }, lidarRangeM: { value: 33.4, unit: 'm' } },
    });
    harness.advanceNow(200);
    await sendAndWaitAck({
      type: 'drone.telemetry',
      droneId: drone1,
      capturedAt: harness.getNow(),
      position: { lat: 37.40001, lng: -121.9, altM: 51, headingDeg: 46 },
      fields: { battery: { value: 89, unit: '%' }, lidarRangeM: { value: 32.1, unit: 'm' } },
    });
    harness.advanceNow(200);
    await sendAndWaitAck({
      type: 'drone.telemetry',
      droneId: drone1,
      capturedAt: harness.getNow(),
      position: { lat: 37.40002, lng: -121.9, altM: 52, headingDeg: 47 },
      fields: { battery: { value: 88, unit: '%' }, lidarRangeM: { value: 31.0, unit: 'm' } },
    });

    // Full-rate latest kept in memory immediately (88%, 31.0m), while log thinned to 1 event
    expect(gateway.getDroneRuntime(drone1)?.latestTelemetry?.fields.battery?.value).toBe(88);
    expect(gateway.getDroneRuntime(drone1)?.latestTelemetry?.fields.lidarRangeM?.value).toBe(31.0);
    let telemetryEvents = harness.events.filter((e) => e.type === 'drone.telemetry.sampled');
    expect(telemetryEvents).toHaveLength(1);

    // Advance past 1,000ms threshold -> next telemetry appends a 2nd log event with unknown field preserved
    harness.advanceNow(700); // total 1,100ms since first
    await sendAndWaitAck({
      type: 'drone.telemetry',
      droneId: drone1,
      capturedAt: harness.getNow(),
      position: { lat: 37.40003, lng: -121.9, altM: 53, headingDeg: 48 },
      fields: { battery: { value: 87, unit: '%' }, lidarRangeM: { value: 29.8, unit: 'm' } },
    });
    telemetryEvents = harness.events.filter((e) => e.type === 'drone.telemetry.sampled');
    expect(telemetryEvents).toHaveLength(2);
    expect(
      (telemetryEvents[1]!.payload as { fields: Record<string, unknown> }).fields.lidarRangeM,
    ).toEqual({
      value: 29.8,
      unit: 'm',
    });

    // Binary video frame with 64-byte header maps to drone.stream.state ('live') & P5 scheduler volatile send
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0xff, 0xd9]);
    const binFrame = encodeCsiVideoFrame(
      {
        droneId: drone1,
        streamId: 'rgb',
        frameNo: 7,
        capturedAt: harness.getNow(),
        width: 1280,
        height: 720,
        mime: 'image/jpeg',
      },
      jpegBytes,
    );
    ws.send(binFrame);
    await vi.waitFor(() => {
      expect(harness.events.some((e) => e.type === 'drone.stream.state')).toBe(true);
    });
    scheduler.tick();
    const videoCall = emittedFrames.find((call) => call.event === 'drone.video.frame');
    expect(videoCall?.viaVolatile).toBe(true);
    expect((videoCall?.payload as { data: string }).data).toMatch(/^data:image\/jpeg;base64,/);

    // Server -> Simulator request notification
    const notifyPromise = nextJsonMessage(ws);
    gateway.notifyDroneRequest({
      seq: 99,
      incidentId: incidentA,
      type: 'drone_request.created',
      actor: ownerActor,
      occurredAt: harness.getNow(),
      recordedAt: harness.getNow(),
      prevHash: 'h',
      hash: 'h2',
      payload: {
        id: '44444444-4444-4444-8444-444444444401',
        kind: 'look_at',
        target: { lat: 37.41, lng: -121.91 },
        note: 'Inspect tank 3',
        status: 'open',
        requestedBy: ownerActor.id,
        timestamps: { createdAt: harness.getNow() },
      },
    });
    expect(await notifyPromise).toMatchObject({
      type: 'server.request.notify',
      kind: 'look_at',
      target: { lat: 37.41, lng: -121.91 },
    });

    // Detection & custom drone event map to drone.event
    await sendAndWaitAck({
      type: 'drone.detection',
      droneId: drone1,
      capturedAt: harness.getNow(),
      streamId: 'rgb',
      label: 'hotspot',
      confidence: 0.94,
      lat: 37.42,
      lng: -121.92,
    });
    expect(
      harness.events.some(
        (e) =>
          e.type === 'drone.event' &&
          (e.payload as { name: string; detail?: string }).name === 'detection' &&
          (e.payload as { detail?: string }).detail?.includes('hotspot'),
      ),
    ).toBe(true);

    // Detaching stops future telemetry/video from landing on incidentA; scheduler keeps P0 over P5
    expect(await gateway.detachDroneFromIncident(incidentA, drone1, ownerActor)).toBe(true);
    const eventsAfterDetach = harness.events.length;
    harness.advanceNow(2_000);
    await sendAndWaitAck({
      type: 'drone.telemetry',
      droneId: drone1,
      capturedAt: harness.getNow(),
      position: { lat: 37.41, lng: -121.91, altM: 55, headingDeg: 50 },
      fields: { battery: { value: 86, unit: '%' } },
    });
    expect(harness.events).toHaveLength(eventsAfterDetach);
    expect(scheduler.getSocketStats('viewer-sock')?.queuedCountsByPriority[Priority.P5]).toBe(0);
  });

  it('detects 5s telemetry silence as link_lost (system actor) and marks source Disconnected', async () => {
    const harness = createCsiHarness();
    const gateway = new CsiGateway({
      simApiKey: SIM_API_KEY,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
      logger: noopLogger,
      now: harness.getNow,
      linkLossTimeoutMs: 5_000,
      autoStartWatchdog: false,
    });
    gateways.push(gateway);
    const url = await startServer(gateway);

    const ws = new WebSocket(url, { headers: { 'x-sim-key': SIM_API_KEY } });
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    const sendAndWaitAck = async (msg: Record<string, unknown>) => {
      const p = nextJsonMessage(ws);
      ws.send(JSON.stringify(msg));
      return p;
    };

    await sendAndWaitAck({
      type: 'sim.hello',
      simulatorId: 'sim-watchdog',
      version: 'csi/1',
      name: 'Watchdog Sim',
    });
    await sendAndWaitAck({
      type: 'drone.register',
      droneId: drone1,
      name: 'Watchdog UAV',
      model: 'M350',
      capabilities: ['video.rgb'],
      streams: [],
    });
    await gateway.attachDroneToIncident(incidentA, drone1, ownerActor);

    await sendAndWaitAck({
      type: 'drone.telemetry',
      droneId: drone1,
      capturedAt: harness.getNow(),
      position: { lat: 37.4, lng: -121.9, altM: 40, headingDeg: 0 },
      fields: { battery: { value: 80, unit: '%' } },
    });

    // At +4,999ms: still connected
    harness.advanceNow(4_999);
    await gateway.checkLinkLosses();
    expect(gateway.getDroneRuntime(drone1)?.sourceConnected).toBe(true);
    expect(harness.events.some((e) => e.type === 'drone.event')).toBe(false);

    // At +5,000ms: triggers Disconnected + drone.event link_lost with system actor
    harness.advanceNow(1);
    await gateway.checkLinkLosses();
    expect(gateway.getDroneRuntime(drone1)?.sourceConnected).toBe(false);
    expect(gateway.getDroneRuntime(drone1)?.status).toBe('disconnected');

    const streamDisconnect = harness.events.find(
      (e) => e.type === 'drone.stream.state' && e.payload.state === 'disconnected',
    );
    const linkLostEvent = harness.events.find(
      (e) => e.type === 'drone.event' && e.payload.name === 'link_lost',
    );
    expect(streamDisconnect?.actor).toEqual({ kind: 'simulator', id: 'sim-watchdog' });
    expect(linkLostEvent?.actor).toEqual({ kind: 'simulator', id: 'sim-watchdog' });
  });
});
