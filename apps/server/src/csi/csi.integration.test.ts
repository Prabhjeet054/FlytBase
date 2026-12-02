import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  GapError,
  createInitialState,
  reduce,
  type CsiServerToSimMessage,
  type IncidentEvent,
  type IncidentState,
} from '@lir/shared';
import { PrismaClient } from '@prisma/client';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { buildApp, type BuiltApp } from '../app.js';
import type { Config } from '../config.js';
import { EventStore } from '../events/eventStore.js';

const execFileAsync = promisify(execFile);
const serverRoot = fileURLToPath(new URL('../..', import.meta.url));
const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident';

function baseDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    url.searchParams.delete('schema');
    url.searchParams.delete('connection_limit');
    url.searchParams.delete('pool_timeout');
    return url.toString();
  }
  try {
    const envFile = readFileSync(new URL('../../../../.env', import.meta.url), 'utf8');
    const line = envFile.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
    const value = line?.slice('DATABASE_URL='.length).trim();
    if (value) {
      const url = new URL(value);
      url.searchParams.delete('schema');
      url.searchParams.delete('connection_limit');
      url.searchParams.delete('pool_timeout');
      return url.toString();
    }
  } catch {
    // Fallback to local compose default.
  }
  return LOCAL_DATABASE_URL;
}

async function waitUntil(
  predicate: () => boolean,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

describe('CSI integration against Postgres and Socket.IO', () => {
  const schema = `csi_int_${randomUUID().replace(/-/g, '')}`;
  const databaseUrl = new URL(baseDatabaseUrl());
  databaseUrl.searchParams.set('schema', schema);

  let admin: PrismaClient | undefined;
  let prisma: PrismaClient;
  let eventStore: EventStore;
  let config: Config;
  const activeApps: BuiltApp[] = [];
  const activeWs: WebSocket[] = [];
  const activeIoSockets: Socket[] = [];

  beforeAll(async () => {
    const adminUrl = new URL(baseDatabaseUrl());
    adminUrl.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);

    await execFileAsync(
      fileURLToPath(new URL('../../node_modules/.bin/prisma', import.meta.url)),
      ['migrate', 'deploy'],
      {
        cwd: serverRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
      },
    );

    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl.toString() } } });
    eventStore = new EventStore(prisma);
    config = {
      DATABASE_URL: databaseUrl.toString(),
      PUBLIC_BASE_URL: 'http://localhost:5173',
      OPERATOR_PASSCODE: 'csi-passcode',
      SIM_API_KEY: 'csi-secret-sim-key',
      SESSION_SECRET: 'csi-session-secret',
      UPLOAD_DIR: './data/uploads',
      PORT: 0,
      HOST: '127.0.0.1',
    };
  }, 60_000);

  afterAll(async () => {
    for (const sock of activeIoSockets.splice(0)) sock.disconnect();
    for (const ws of activeWs.splice(0)) ws.terminate();
    for (const built of activeApps.splice(0)) await built.app.close();
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });

  async function seedIncident() {
    const now = Date.now();
    const incidentId = randomUUID();
    const ownerId = randomUUID();
    const fieldId = randomUUID();
    const ownerToken = randomBytes(24).toString('base64url');
    const fieldToken = randomBytes(24).toString('base64url');

    await prisma.incident.create({
      data: {
        id: incidentId,
        title: `CSI Incident ${incidentId.slice(0, 8)}`,
        type: 'fire',
        status: 'active',
        createdAt: BigInt(now),
        ownerParticipantId: ownerId,
        lat: 37.4,
        lng: -121.9,
      },
    });
    for (const [id, name, role, token] of [
      [ownerId, 'Owner', 'owner', ownerToken],
      [fieldId, 'Field Responder', 'field', fieldToken],
    ] as const) {
      await prisma.participant.create({
        data: {
          id,
          incidentId,
          displayName: name,
          organization: 'Fire',
          role,
          joinedAt: BigInt(now),
          deviceKind: role === 'owner' ? 'desktop' : 'phone',
          lastSeenAt: BigInt(now),
        },
      });
      await prisma.session.create({
        data: {
          id: randomUUID(),
          incidentId,
          participantId: id,
          tokenHash: createHash('sha256').update(token).digest('hex'),
          createdAt: BigInt(now),
        },
      });
    }
    await eventStore.append(
      incidentId,
      'incident.created',
      { kind: 'participant', id: ownerId },
      now,
      {
        id: incidentId,
        title: `CSI Incident ${incidentId.slice(0, 8)}`,
        type: 'fire',
        status: 'active',
        createdAt: now,
        ownerParticipantId: ownerId,
        location: { lat: 37.4, lng: -121.9 },
      },
    );
    await eventStore.append(
      incidentId,
      'participant.joined',
      { kind: 'participant', id: ownerId },
      now,
      {
        id: ownerId,
        incidentId,
        displayName: 'Owner',
        organization: 'Fire',
        role: 'owner',
        joinedAt: now,
        lastSeenAt: now,
        deviceKind: 'desktop',
      },
    );
    await eventStore.append(
      incidentId,
      'participant.joined',
      { kind: 'participant', id: fieldId },
      now,
      {
        id: fieldId,
        incidentId,
        displayName: 'Field Responder',
        organization: 'Fire',
        role: 'field',
        joinedAt: now,
        lastSeenAt: now,
        deviceKind: 'phone',
      },
    );

    return { incidentId, ownerId, fieldId, ownerToken, fieldToken };
  }

  function sendWsAndWaitAck(
    ws: WebSocket,
    msg: Record<string, unknown>,
  ): Promise<CsiServerToSimMessage> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        ws.off('message', onMessage);
        reject(err);
      };
      const onMessage = (raw: Buffer) => {
        ws.off('error', onError);
        resolve(JSON.parse(raw.toString('utf8')) as CsiServerToSimMessage);
      };
      ws.once('error', onError);
      ws.once('message', onMessage);
      ws.send(JSON.stringify(msg));
    });
  }

  it('enforces key auth, delivers attached heterogeneous drones with custom fields, hides unattached drones, and detects 5s link loss', async () => {
    const built = await buildApp({ config, prisma, eventStore });
    activeApps.push(built);
    const baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    const csiUrl = `${baseUrl.replace(/^http/, 'ws')}/csi`;

    // 1. Unauthenticated /csi fails before upgrade
    await expect(
      new Promise<void>((resolve, reject) => {
        const badWs = new WebSocket(csiUrl);
        activeWs.push(badWs);
        badWs.once('open', () => reject(new Error('Expected missing key rejection')));
        badWs.once('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        badWs.once('error', reject);
      }),
    ).resolves.toBeUndefined();

    // 2. Valid key connects
    const ws = new WebSocket(csiUrl, { headers: { 'x-sim-key': config.SIM_API_KEY } });
    activeWs.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    const { incidentId, ownerToken, fieldToken } = await seedIncident();

    // Connect field participant via Socket.IO
    let fieldState: IncidentState = createInitialState();
    const fieldEvents: IncidentEvent[] = [];
    const fieldSocket = connectSocket(baseUrl, {
      auth: { sessionToken: fieldToken },
      transports: ['websocket', 'polling'],
    });
    activeIoSockets.push(fieldSocket);

    let synced = false;
    const applyEvents = (batch: IncidentEvent[]) => {
      for (const ev of batch) {
        try {
          fieldState = reduce(fieldState, ev);
        } catch (error) {
          if (error instanceof GapError) {
            fieldSocket.emit('events.fetch', { fromSeq: error.expectedSeq });
            return;
          }
          throw error;
        }
      }
    };

    fieldSocket.on('connect', () => {
      fieldSocket.emit('hello', {});
    });
    fieldSocket.on('snapshot', (payload: { state: IncidentState }) => {
      fieldState = payload.state;
      synced = true;
    });
    fieldSocket.on('events.batch', (payload: { events: IncidentEvent[] }) => {
      applyEvents(payload.events);
    });
    fieldSocket.on('incident-event', (ev: IncidentEvent) => {
      fieldEvents.push(ev);
      applyEvents([ev]);
    });
    await waitUntil(() => synced, 'field socket synced');

    const droneA = randomUUID();
    const droneB = randomUUID();
    const unattachedDrone = randomUUID();

    expect(
      await sendWsAndWaitAck(ws, {
        type: 'sim.hello',
        simulatorId: 'sim-e2e',
        version: 'csi/1',
        name: 'Integration Sim',
      }),
    ).toMatchObject({ ok: true });

    for (const [id, name, model] of [
      [droneA, 'Alpha M350', 'Matrice 350'],
      [droneB, 'Bravo Evo', 'Autel Evo Max'],
      [unattachedDrone, 'Ghost Reserve', 'Reserve Airframe'],
    ] as const) {
      expect(
        await sendWsAndWaitAck(ws, {
          type: 'drone.register',
          droneId: id,
          name,
          model,
          capabilities: ['video.rgb'],
          streams: [],
        }),
      ).toMatchObject({ ok: true, droneId: id });
    }

    // Send initial telemetry for unattached drone -> must NOT appear on incident
    const t0 = Date.now();
    await sendWsAndWaitAck(ws, {
      type: 'drone.telemetry',
      droneId: unattachedDrone,
      capturedAt: t0,
      position: { lat: 37.9, lng: -122.0, altM: 99, headingDeg: 10 },
      fields: { secret_field: { value: 123 } },
    });

    // Attach droneA and droneB as incident owner
    for (const targetDrone of [droneA, droneB]) {
      const attachRes = await built.app.inject({
        method: 'POST',
        url: `/api/incidents/${incidentId}/drones/${targetDrone}/attach`,
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(attachRes.statusCode).toBe(200);
    }

    // Field participant cannot list unattached simulator inventory
    const forbiddenAvailable = await built.app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}/drones/available`,
      headers: { authorization: `Bearer ${fieldToken}` },
    });
    expect(forbiddenAvailable.statusCode).toBe(403);

    // Send distinct model telemetry field sets for droneA and droneB
    const t1 = Date.now();
    await sendWsAndWaitAck(ws, {
      type: 'drone.telemetry',
      droneId: droneA,
      capturedAt: t1,
      position: { lat: 37.41, lng: -121.91, altM: 45, headingDeg: 90 },
      fields: {
        battery_pct: { value: 76, unit: '%' },
        wind_mps: { value: 6.4, unit: 'm/s' },
      },
    });
    await sendWsAndWaitAck(ws, {
      type: 'drone.telemetry',
      droneId: droneB,
      capturedAt: t1,
      position: { lat: 37.42, lng: -121.92, altM: 60, headingDeg: 180 },
      fields: {
        battery_v: { value: 23.8, unit: 'V' },
        satellites: { value: 18 },
        signal_dbm: { value: -68, unit: 'dBm' },
        payload_temp_c: { value: 41.5, unit: 'C' },
      },
    });

    await waitUntil(
      () =>
        Boolean(fieldState.drones[droneA]?.telemetry.battery_pct) &&
        Boolean(fieldState.drones[droneB]?.telemetry.payload_temp_c),
      'participant receives both drones with custom fields',
    );

    expect(Object.keys(fieldState.drones[droneA]!.telemetry).sort()).toEqual([
      'battery_pct',
      'wind_mps',
    ]);
    expect(Object.keys(fieldState.drones[droneB]!.telemetry).sort()).toEqual([
      'battery_v',
      'payload_temp_c',
      'satellites',
      'signal_dbm',
    ]);
    expect(fieldState.drones[unattachedDrone]).toBeUndefined();

    const apiDronesRes = await built.app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}/drones`,
      headers: { authorization: `Bearer ${fieldToken}` },
    });
    expect(apiDronesRes.statusCode).toBe(200);
    expect(apiDronesRes.json<{ drones: Array<{ id: string }> }>().drones.map((d) => d.id)).toEqual([
      droneA,
      droneB,
    ]);

    // Stop telemetry for droneA for ~6s while keeping droneB alive -> link_lost on droneA only
    const keepAliveTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'drone.telemetry',
            droneId: droneB,
            capturedAt: Date.now(),
            position: { lat: 37.42, lng: -121.92, altM: 60, headingDeg: 180 },
            fields: {
              battery_v: { value: 23.7, unit: 'V' },
              satellites: { value: 18 },
              signal_dbm: { value: -68, unit: 'dBm' },
              payload_temp_c: { value: 41.6, unit: 'C' },
            },
          }),
        );
      }
    }, 1_500);

    try {
      await waitUntil(
        () =>
          fieldState.drones[droneA]?.status === 'disconnected' &&
          fieldEvents.some(
            (e) =>
              e.type === 'drone.event' &&
              e.payload.droneId === droneA &&
              e.payload.name === 'link_lost' &&
              e.actor.kind === 'system',
          ),
        'droneA marked disconnected with system link_lost event within ~6s',
        9_000,
      );
      expect(fieldState.drones[droneB]?.status).toBe('connected');
      expect(
        fieldEvents.some(
          (e) => e.payload && 'droneId' in e.payload && e.payload.droneId === unattachedDrone,
        ),
      ).toBe(false);
    } finally {
      clearInterval(keepAliveTimer);
    }
  }, 20_000);

  it('thins 10 Hz telemetry for 60 s to ~60 log events while delivering live updates at the scheduler rate', async () => {
    let simNow = Date.now() - 60_000;
    const built = await buildApp({
      config,
      prisma,
      eventStore,
      csiOptions: {
        now: () => simNow,
        autoStartWatchdog: false,
      },
    });
    activeApps.push(built);
    const baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    const csiUrl = `${baseUrl.replace(/^http/, 'ws')}/csi`;

    const { incidentId, ownerToken, fieldToken } = await seedIncident();
    const droneId = randomUUID();

    const ws = new WebSocket(csiUrl, { headers: { 'x-sim-key': config.SIM_API_KEY } });
    activeWs.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    const viewerSocket = connectSocket(baseUrl, {
      auth: { sessionToken: fieldToken },
      transports: ['websocket', 'polling'],
    });
    activeIoSockets.push(viewerSocket);

    let synced = false;
    let loggedTelemetryReceived = 0;
    let liveTelemetryReceived = 0;
    viewerSocket.on('connect', () => viewerSocket.emit('hello', {}));
    viewerSocket.on('snapshot', () => {
      synced = true;
    });
    viewerSocket.on('incident-event', (ev: IncidentEvent) => {
      if (ev.type === 'drone.telemetry.sampled') {
        loggedTelemetryReceived += 1;
      }
    });
    viewerSocket.on('drone.telemetry.live', (payload: { droneId: string }) => {
      if (payload.droneId === droneId) {
        liveTelemetryReceived += 1;
      }
    });
    await waitUntil(() => synced, 'viewer synced');

    await sendWsAndWaitAck(ws, {
      type: 'sim.hello',
      simulatorId: 'sim-10hz',
      version: 'csi/1',
      name: '10Hz Telemetry Sim',
    });
    await sendWsAndWaitAck(ws, {
      type: 'drone.register',
      droneId,
      name: 'Fast Streamer',
      model: 'M350 RTK',
      capabilities: ['video.rgb'],
      streams: [],
    });
    const attachRes = await built.app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/drones/${droneId}/attach`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(attachRes.statusCode).toBe(200);

    // 10 Hz for 60 simulated seconds = 600 samples spaced at 100ms intervals.
    // Pause 55ms every 5 samples so PrioritySendScheduler drains continuously at its 50ms tick rate (~6.6s wall time).
    for (let sample = 0; sample < 600; sample += 1) {
      ws.send(
        JSON.stringify({
          type: 'drone.telemetry',
          droneId,
          capturedAt: simNow,
          position: { lat: 37.4 + sample * 0.000001, lng: -121.9, altM: 50, headingDeg: 90 },
          fields: {
            battery: { value: 95 - (sample % 40), unit: '%' },
            sampleNo: { value: sample + 1 },
          },
        }),
      );
      simNow += 100;
      if ((sample + 1) % 5 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 55));
      }
    }

    await waitUntil(
      () => loggedTelemetryReceived >= 58 && liveTelemetryReceived > 0,
      'logged and live telemetry settled',
      15_000,
    );

    const loggedCount = await prisma.event.count({
      where: { incidentId, type: 'drone.telemetry.sampled' },
    });
    expect(loggedCount).toBeGreaterThanOrEqual(58);
    expect(loggedCount).toBeLessThanOrEqual(62);

    const totalViewerUpdates = loggedTelemetryReceived + liveTelemetryReceived;
    expect(totalViewerUpdates).toBeGreaterThan(loggedCount);
  }, 30_000);
});
