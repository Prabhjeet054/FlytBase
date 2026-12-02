import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { IncidentEvent } from '@lir/shared';
import { PrismaClient } from '@prisma/client';
import { DroneSimulatorService } from '../../../simulator/src/csiClient.js';
import { DRONE_PROFILES } from '../../../simulator/src/profiles.js';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../app.js';
import type { Config } from '../config.js';
import { EventStore } from '../events/eventStore.js';

const execFileAsync = promisify(execFile);
const serverRoot = fileURLToPath(new URL('../..', import.meta.url));
const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident';
const DRONE_ID = DRONE_PROFILES[0]!.droneId;
const BUILDING_B = { lat: 37.39982, lng: -121.90043 };

function baseDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? readDotEnv() ?? LOCAL_DATABASE_URL;
  const url = new URL(raw);
  url.searchParams.delete('schema');
  url.searchParams.delete('connection_limit');
  url.searchParams.delete('pool_timeout');
  return url.toString();
}

function readDotEnv(): string | undefined {
  try {
    const envFile = readFileSync(new URL('../../../../.env', import.meta.url), 'utf8');
    return envFile
      .split('\n')
      .find((entry) => entry.startsWith('DATABASE_URL='))
      ?.slice('DATABASE_URL='.length)
      .trim();
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

describe('drone video relay', () => {
  const schema = `vid_${randomUUID().replace(/-/g, '')}`;
  const databaseUrl = new URL(baseDatabaseUrl());
  databaseUrl.searchParams.set('schema', schema);
  const uploadDir = mkdtempSync(join(tmpdir(), 'lir-video-'));

  let admin: PrismaClient | undefined;
  let prisma: PrismaClient;
  let built: BuiltApp;
  let baseUrl = '';
  let service: DroneSimulatorService | undefined;
  const sockets: Socket[] = [];
  const heartbeats: Array<ReturnType<typeof setInterval>> = [];

  beforeAll(async () => {
    const adminUrl = new URL(baseDatabaseUrl());
    adminUrl.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await execFileAsync(
      fileURLToPath(new URL('../../node_modules/.bin/prisma', import.meta.url)),
      ['migrate', 'deploy'],
      { cwd: serverRoot, env: { ...process.env, DATABASE_URL: databaseUrl.toString() } },
    );
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl.toString() } } });
    const config: Config = {
      DATABASE_URL: databaseUrl.toString(),
      PUBLIC_BASE_URL: 'http://localhost:5173',
      OPERATOR_PASSCODE: 'video-passcode',
      SIM_API_KEY: 'video-sim-key',
      SESSION_SECRET: 'video-session-secret',
      UPLOAD_DIR: uploadDir,
      PORT: 0,
      HOST: '127.0.0.1',
    };
    const eventStore = new EventStore(prisma);
    built = await buildApp({
      config,
      prisma,
      eventStore,
      csiOptions: { linkCheckIntervalMs: 250 },
    });
    baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    service = new DroneSimulatorService({
      csiUrl: `${baseUrl.replace(/^http/, 'ws')}/csi`,
      simApiKey: config.SIM_API_KEY,
      profiles: [
        {
          ...DRONE_PROFILES[0]!,
          streams: DRONE_PROFILES[0]!.streams.filter((stream) => stream.streamId === 'rgb'),
        },
      ],
      telemetryHz: 2,
      videoHz: 2,
      autoConnect: true,
      autoStartTimers: true,
    });
  }, 60_000);

  afterAll(async () => {
    for (const timer of heartbeats) clearInterval(timer);
    for (const socket of sockets) socket.disconnect();
    await service?.close();
    await built?.app.close();
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });

  it('relays rgb only to subscribers, freezes, saves keyframes, and alerts on Building B', async () => {
    const now = Date.now();
    const incidentId = randomUUID();
    const ownerId = randomUUID();
    const idleId = randomUUID();
    const lateId = randomUUID();
    const ownerToken = randomBytes(24).toString('base64url');
    const idleToken = randomBytes(24).toString('base64url');
    const lateToken = randomBytes(24).toString('base64url');
    await prisma.incident.create({
      data: {
        id: incidentId,
        title: 'Video relay',
        type: 'fire',
        status: 'active',
        createdAt: BigInt(now),
        ownerParticipantId: ownerId,
        lat: 37.4,
        lng: -121.9,
        siteId: 'chemical-site',
      },
    });
    for (const [id, name, token] of [
      [ownerId, 'Subscriber', ownerToken],
      [idleId, 'Bystander', idleToken],
      [lateId, 'Late viewer', lateToken],
    ] as const) {
      await prisma.participant.create({
        data: {
          id,
          incidentId,
          displayName: name,
          organization: 'County Fire',
          role: id === ownerId ? 'owner' : 'field',
          joinedAt: BigInt(now),
          deviceKind: 'desktop',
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

    await waitUntil(() => service!.getStatus().connected, 'simulator connected', 8_000);
    service!.setStreamEncode(DRONE_ID, 'rgb', { width: 320, height: 180, jpegQuality: 0.5 });
    await waitUntil(
      async () => {
        const response = await built.app.inject({
          method: 'POST',
          url: `/api/incidents/${incidentId}/drones/${DRONE_ID}/attach`,
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        return response.statusCode === 200;
      },
      'drone attached',
      8_000,
    );

    const subscribedBytes = { n: 0 };
    const idleBytes = { n: 0 };
    const subscribedEvents: IncidentEvent[] = [];
    const subscriber = openViewer(ownerToken, subscribedBytes, subscribedEvents);
    openViewer(idleToken, idleBytes);
    subscriber.emit('drone.video.subscribe', { droneId: DRONE_ID, streamId: 'rgb' });

    await waitUntil(() => subscribedBytes.n > 0, 'subscribed viewer receives a frame', 8_000);
    await sleep(30_000);

    const framesDir = join(uploadDir, 'incidents', incidentId, 'frames');
    const filesBefore = readdirSync(framesDir);
    const mediaBefore = await prisma.media.findMany({ where: { incidentId, kind: 'snapshot' } });
    expect(idleBytes.n).toBe(0);
    expect(subscribedBytes.n).toBeGreaterThan(idleBytes.n);
    expect(filesBefore.length).toBeGreaterThanOrEqual(6);
    expect(filesBefore.length).toBeLessThanOrEqual(8);
    expect(mediaBefore).toHaveLength(filesBefore.length);
    console.log(
      `video bytes subscribed=${subscribedBytes.n} unsubscribed=${idleBytes.n} keyframes=${filesBefore.length}`,
    );

    const detectedAt = Date.now();
    service!.publishCsi({
      type: 'drone.detection',
      droneId: DRONE_ID,
      capturedAt: detectedAt,
      streamId: 'rgb',
      label: 'person',
      confidence: 0.93,
      lat: BUILDING_B.lat,
      lng: BUILDING_B.lng,
    });
    await waitUntil(
      async () => {
        const rows = await prisma.media.count({ where: { incidentId, kind: 'snapshot' } });
        return rows >= mediaBefore.length + 3;
      },
      'frames saved around the detection',
      8_000,
    );
    const around = await prisma.media.findMany({ where: { incidentId, kind: 'snapshot' } });
    const burst = around.filter((row) => {
      const at = Number(row.capturedAt);
      return (
        at >= detectedAt - 10_000 &&
        at <= detectedAt + 10_000 &&
        !mediaBefore.some((prev) => prev.id === row.id)
      );
    });
    expect(burst.length).toBeGreaterThanOrEqual(3);

    const log = await new EventStore(prisma).list(incidentId, {
      limit: 8_000,
      types: ['alert.raised'],
    });
    expect(
      log.some(
        (event) => event.type === 'alert.raised' && event.payload.message.includes('Building B'),
      ),
    ).toBe(true);

    const freezeAt = Date.now();
    service!.freezeStream(DRONE_ID, 'rgb');
    await waitUntil(
      () =>
        subscribedEvents.some(
          (event) =>
            event.type === 'drone.stream.state' &&
            event.payload.state === 'frozen' &&
            event.payload.streamId === 'rgb',
        ),
      'viewer receives frozen',
      5_000,
    );
    expect(Date.now() - freezeAt).toBeLessThanOrEqual(5_000);
    const stored = await new EventStore(prisma).list(incidentId, {
      limit: 8_000,
      types: ['drone.stream.state'],
    });
    expect(
      stored.some(
        (event) => event.type === 'drone.stream.state' && event.payload.state === 'frozen',
      ),
    ).toBe(true);

    const lateBytes = { n: 0 };
    const late = openViewer(lateToken, lateBytes);
    await waitUntil(() => late.connected, 'late viewer connected', 5_000);
    late.emit('heartbeat', { downlinkMbps: 50, rttMs: 20, quality: 'good', visibility: 'visible' });
    const subscribeAt = Date.now();
    late.emit('drone.video.subscribe', { droneId: DRONE_ID, streamId: 'rgb' });
    await waitUntil(() => lateBytes.n > 0, 'cached frame', 500);
    expect(Date.now() - subscribeAt).toBeLessThanOrEqual(500);
    expect(idleBytes.n).toBe(0);
  }, 90_000);

  function openViewer(token: string, bytes: { n: number }, events?: IncidentEvent[]): Socket {
    const socket = connectSocket(baseUrl, {
      auth: { sessionToken: token },
      transports: ['websocket'],
    });
    sockets.push(socket);
    const beat = () =>
      socket.emit('heartbeat', {
        downlinkMbps: 50,
        rttMs: 20,
        quality: 'good',
        visibility: 'visible',
      });
    socket.on('connect', () => {
      socket.emit('hello', {});
      beat();
    });
    socket.on('drone.video.frame', (payload: unknown) => {
      bytes.n += Buffer.byteLength(JSON.stringify(payload));
    });
    if (events) {
      socket.on('incident-event', (event: IncidentEvent) => {
        events.push(event);
      });
    }
    heartbeats.push(setInterval(beat, 4_000));
    return socket;
  }
});
