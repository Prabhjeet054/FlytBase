import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  GapError,
  createInitialState,
  reduce,
  type IncidentEvent,
  type IncidentState,
  type SocketCommandReply,
} from '@lir/shared';
import { PrismaClient } from '@prisma/client';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../app.js';
import type { Config } from '../config.js';
import { EventStore } from '../events/eventStore.js';
import { canonicalJson } from '../events/hash.js';

const execFileAsync = promisify(execFile);
const serverRoot = fileURLToPath(new URL('../..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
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

function hashState(state: IncidentState): string {
  return createHash('sha256').update(canonicalJson(state)).digest('hex');
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not determine free port')));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = new Error(`Health returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not become healthy within ${timeoutMs}ms`, { cause: lastError });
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

interface SyncedClient {
  socket: Socket;
  getState: () => IncidentState;
  getReceivedSeqs: () => number[];
  waitForSync: (minSeq?: number) => Promise<void>;
  close: () => void;
}

function createSyncedClient(baseUrl: string, sessionToken: string): SyncedClient {
  let state = createInitialState();
  const receivedSeqs: number[] = [];
  let synced = false;

  const socket = connectSocket(baseUrl, {
    auth: { sessionToken },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 200,
    reconnectionDelayMax: 1_500,
    randomizationFactor: 0.25,
  });

  const applyWithGapRecovery = (events: IncidentEvent[]) => {
    for (const event of events) {
      try {
        const next = reduce(state, event);
        if (next !== state) {
          state = next;
          receivedSeqs.push(event.seq);
        }
      } catch (error) {
        if (error instanceof GapError) {
          socket.emit('events.fetch', { fromSeq: error.expectedSeq });
          return false;
        }
        throw error;
      }
    }
    return true;
  };

  socket.on('connect', () => {
    synced = false;
    socket.emit('hello', state.lastSeq > 0 ? { lastSeq: state.lastSeq } : {});
  });

  socket.on('snapshot', (payload: { state: IncidentState; lastSeq: number }) => {
    state = payload.state;
    synced = true;
  });

  socket.on('events.batch', (payload: { events: IncidentEvent[]; hasMore?: boolean }) => {
    const ok = applyWithGapRecovery(payload.events);
    if (ok && !payload.hasMore) {
      synced = true;
    }
  });

  socket.on('incident-event', (event: IncidentEvent) => {
    applyWithGapRecovery([event]);
  });

  return {
    socket,
    getState: () => state,
    getReceivedSeqs: () => [...receivedSeqs],
    waitForSync: (minSeq = 0) =>
      waitUntil(() => socket.connected && synced && state.lastSeq >= minSeq, `sync >= ${minSeq}`),
    close: () => {
      socket.disconnect();
    },
  };
}

describe('realtime integration against Postgres', () => {
  const schema = `lir_rt_${randomBytes(4).toString('hex')}`;
  const baseUrl = baseDatabaseUrl();
  const databaseUrl = new URL(baseUrl);
  databaseUrl.searchParams.set('schema', schema);
  databaseUrl.searchParams.set('connection_limit', '40');
  databaseUrl.searchParams.set('pool_timeout', '30');

  let admin: PrismaClient;
  let prisma: PrismaClient;
  let eventStore: EventStore;
  let built: BuiltApp;
  let serverUrl: string;

  const activeProcesses: ChildProcess[] = [];

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: baseUrl } } });
    try {
      await admin.$queryRaw`SELECT 1`;
    } catch {
      await execFileAsync('docker', ['compose', 'up', '-d', '--wait', 'postgres'], {
        cwd: repoRoot,
      });
    }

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
    const config: Config = {
      DATABASE_URL: databaseUrl.toString(),
      PUBLIC_BASE_URL: 'http://localhost:5173',
      OPERATOR_PASSCODE: 'rt-passcode',
      SIM_API_KEY: 'rt-sim-key',
      SESSION_SECRET: 'rt-session-secret',
      UPLOAD_DIR: './data/uploads',
      PORT: 0,
      HOST: '127.0.0.1',
    };
    built = await buildApp({ config, prisma, eventStore });
    serverUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
  }, 60_000);

  afterAll(async () => {
    for (const child of activeProcesses) {
      if (child.exitCode === null && child.pid !== undefined) {
        try {
          if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
      }
    }
    await built?.app.close();
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });

  async function seedIncidentWithParticipants(count = 1) {
    const now = Date.now();
    const incidentId = randomUUID();
    const ownerId = randomUUID();
    await prisma.incident.create({
      data: {
        id: incidentId,
        title: `Realtime integration ${incidentId.slice(0, 8)}`,
        type: 'fire',
        status: 'active',
        createdAt: BigInt(now),
        ownerParticipantId: ownerId,
        lat: 12.97,
        lng: 77.59,
      },
    });
    await eventStore.append(
      incidentId,
      'incident.created',
      { kind: 'participant', id: ownerId },
      now,
      {
        id: incidentId,
        title: `Realtime integration ${incidentId.slice(0, 8)}`,
        type: 'fire',
        status: 'active',
        createdAt: now,
        ownerParticipantId: ownerId,
        location: { lat: 12.97, lng: 77.59 },
      },
    );

    const sessions: Array<{ participantId: string; token: string }> = [];
    for (let i = 0; i < count; i += 1) {
      const participantId = i === 0 ? ownerId : randomUUID();
      const role = i === 0 ? 'owner' : 'field';
      const token = `rt-tok-${randomUUID()}`;
      const tokenHash = createHash('sha256').update(token).digest('hex');

      await prisma.participant.create({
        data: {
          id: participantId,
          incidentId,
          displayName: `Responder ${i + 1}`,
          organization: 'Ops',
          role,
          joinedAt: BigInt(now + i),
          presenceStatus: 'disconnected',
          deviceKind: 'desktop',
          lastSeenAt: BigInt(now + i),
        },
      });
      await prisma.session.create({
        data: {
          id: randomUUID(),
          incidentId,
          participantId,
          tokenHash,
          createdAt: BigInt(now + i),
        },
      });
      await eventStore.append(
        incidentId,
        'participant.joined',
        { kind: 'participant', id: participantId },
        now + i,
        {
          id: participantId,
          incidentId,
          displayName: `Responder ${i + 1}`,
          organization: 'Ops',
          role,
          joinedAt: now + i,
          deviceKind: 'desktop',
          lastSeenAt: now + i,
        },
      );
      sessions.push({ participantId, token });
    }
    return { incidentId, ownerId, sessions };
  }

  it('catches up exactly 20 offline events in order without duplicates after 10 live events', async () => {
    const { incidentId, sessions } = await seedIncidentWithParticipants(1);
    const { participantId, token } = sessions[0]!;

    const clientA = createSyncedClient(serverUrl, token);
    try {
      await clientA.waitForSync(3);
      const initialSeq = clientA.getState().lastSeq;
      expect(initialSeq).toBe(3);

      // Append 10 live events while client A is connected
      for (let i = 1; i <= 10; i += 1) {
        await eventStore.append(
          incidentId,
          'bookmark.added',
          { kind: 'participant', id: participantId },
          Date.now(),
          {
            bookmarkId: randomUUID(),
            timelineAt: 1_000 + i,
            note: `Live ${i}`,
            createdBy: participantId,
          },
        );
      }
      await clientA.waitForSync(initialSeq + 10);
      const seqBeforeDisconnect = clientA.getState().lastSeq;
      expect(seqBeforeDisconnect).toBe(13);

      // Disconnect client A (15s debounce means no participant.disconnected event is appended)
      clientA.socket.disconnect();
      await waitUntil(() => !clientA.socket.connected, 'client A disconnect');

      const caughtUpBatches: IncidentEvent[] = [];
      clientA.socket.on('events.batch', (batch: { events: IncidentEvent[] }) => {
        caughtUpBatches.push(...batch.events);
      });

      // Append 20 events while offline
      for (let i = 1; i <= 20; i += 1) {
        await eventStore.append(
          incidentId,
          'bookmark.added',
          { kind: 'participant', id: participantId },
          Date.now(),
          {
            bookmarkId: randomUUID(),
            timelineAt: 2_000 + i,
            note: `Offline ${i}`,
            createdBy: participantId,
          },
        );
      }

      // Reconnect with lastSeq -> receives exactly those 20 events in order, no duplicates
      clientA.socket.connect();
      await clientA.waitForSync(seqBeforeDisconnect + 20);

      const batchSeqs = caughtUpBatches.map((e) => e.seq);
      expect(batchSeqs).toEqual(
        Array.from({ length: 20 }, (_, idx) => seqBeforeDisconnect + 1 + idx),
      );
      const allReceived = clientA.getReceivedSeqs();
      expect(new Set(allReceived).size).toBe(allReceived.length);
      expect(allReceived.filter((seq) => seq > initialSeq)).toEqual(
        Array.from({ length: 30 }, (_, idx) => initialSeq + 1 + idx),
      );
      expect(clientA.getState().lastSeq).toBe(33);
      expect(Object.keys(clientA.getState().bookmarks)).toHaveLength(30);
    } finally {
      clientA.close();
    }
  });

  it('deduplicates a retried command sent 3 times with the same clientId into one DB event', async () => {
    const { incidentId, sessions } = await seedIncidentWithParticipants(1);
    const { token } = sessions[0]!;

    const client = createSyncedClient(serverUrl, token);
    try {
      await client.waitForSync(3);

      const clientId = randomUUID();
      const command = {
        clientId,
        type: 'message.send',
        payload: {
          audience: { type: 'all' as const },
          priority: 'normal' as const,
          requiresAck: false,
          body: 'Retried message body',
          attachments: [],
        },
      };

      const sendOnce = () =>
        new Promise<SocketCommandReply>((resolve) => {
          client.socket.emit('command', command, resolve);
        });

      const [reply1, reply2] = await Promise.all([sendOnce(), sendOnce()]);
      const reply3 = await sendOnce();

      expect(reply1.ok).toBe(true);
      expect(reply2).toEqual(reply1);
      expect(reply3).toEqual(reply1);

      const dbMessages = await prisma.event.findMany({
        where: { incidentId, type: 'message.sent' },
      });
      expect(dbMessages).toHaveLength(1);

      const dbCommandRows = await prisma.clientCommand.findMany({
        where: { clientId },
      });
      expect(dbCommandRows).toHaveLength(1);
      expect(dbCommandRows[0]?.seq).toBe(reply1.ok ? reply1.seq : -1);
    } finally {
      client.close();
    }
  });

  it('reconnects clients automatically within 15s after server SIGKILL + restart with matching lastSeq and state hash', async () => {
    const { sessions } = await seedIncidentWithParticipants(3);
    const [s1, s2, inspectorSession] = sessions;
    const port = await getFreePort();
    const procUrl = `http://127.0.0.1:${port}`;

    const startServerProcess = () => {
      const child = spawn(
        fileURLToPath(new URL('../../node_modules/.bin/tsx', import.meta.url)),
        ['src/index.ts'],
        {
          cwd: serverRoot,
          detached: process.platform !== 'win32',
          env: {
            ...process.env,
            DATABASE_URL: databaseUrl.toString(),
            PUBLIC_BASE_URL: 'http://localhost:5173',
            OPERATOR_PASSCODE: 'rt-passcode',
            SIM_API_KEY: 'rt-sim-key',
            SESSION_SECRET: 'rt-session-secret',
            UPLOAD_DIR: './data/uploads',
            PORT: String(port),
            HOST: '127.0.0.1',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      activeProcesses.push(child);
      return child;
    };

    const killProcessGroup = (child: ChildProcess, signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      if (process.platform !== 'win32') {
        process.kill(-child.pid, signal);
      } else {
        child.kill(signal);
      }
    };

    const proc1 = startServerProcess();
    await waitForHealth(procUrl);

    const client1 = createSyncedClient(procUrl, s1!.token);
    const client2 = createSyncedClient(procUrl, s2!.token);

    try {
      await Promise.all([client1.waitForSync(5), client2.waitForSync(5)]);

      // Send commands before killing server
      const cmdAck = await new Promise<SocketCommandReply>((resolve) => {
        client1.socket.emit(
          'command',
          {
            clientId: randomUUID(),
            type: 'message.send',
            payload: {
              audience: { type: 'all' },
              priority: 'urgent',
              requiresAck: true,
              body: 'Before server crash',
              attachments: [],
            },
          },
          resolve,
        );
      });
      expect(cmdAck.ok).toBe(true);
      const preKillSeq = cmdAck.ok ? cmdAck.seq : -1;
      await Promise.all([client1.waitForSync(preKillSeq), client2.waitForSync(preKillSeq)]);

      // Kill server process abruptly with SIGKILL
      const exited = new Promise<void>((resolve) => proc1.once('exit', () => resolve()));
      killProcessGroup(proc1, 'SIGKILL');
      await exited;
      await waitUntil(
        () => !client1.socket.connected && !client2.socket.connected,
        'clients detect server drop',
      );

      // Restart server process on the same port
      const restartStartedAt = Date.now();
      const proc2 = startServerProcess();
      await waitForHealth(procUrl);

      // Clients reconnect automatically within 15s
      await Promise.all([
        waitUntil(() => client1.socket.connected, 'client1 reconnect', 15_000),
        waitUntil(() => client2.socket.connected, 'client2 reconnect', 15_000),
      ]);
      expect(Date.now() - restartStartedAt).toBeLessThan(15_000);

      // Wait until both clients settle after reconnection & participant.connected events
      await waitUntil(
        () =>
          client1.getState().lastSeq > preKillSeq &&
          client1.getState().lastSeq === client2.getState().lastSeq,
        'clients converge after reconnect',
        15_000,
      );

      // Query authoritative snapshot from restarted server via fresh inspector socket
      const inspectorSocket = connectSocket(procUrl, {
        auth: { sessionToken: inspectorSession!.token },
        transports: ['websocket', 'polling'],
        reconnection: false,
      });
      const serverSnapshot = await new Promise<{ state: IncidentState; lastSeq: number }>(
        (resolve, reject) => {
          inspectorSocket.once('connect_error', reject);
          inspectorSocket.once('connect', () => {
            inspectorSocket.emit('hello', {});
          });
          inspectorSocket.once('snapshot', resolve);
        },
      );
      inspectorSocket.disconnect();

      // Wait for client1 and client2 to include inspector's participant.connected event too
      await Promise.all([
        client1.waitForSync(serverSnapshot.lastSeq),
        client2.waitForSync(serverSnapshot.lastSeq),
      ]);

      expect(client1.getState().lastSeq).toBe(serverSnapshot.lastSeq);
      expect(client2.getState().lastSeq).toBe(serverSnapshot.lastSeq);
      expect(hashState(client1.getState())).toBe(hashState(serverSnapshot.state));
      expect(hashState(client2.getState())).toBe(hashState(serverSnapshot.state));

      // Cleanup second process
      const proc2Exit = new Promise<void>((resolve) => proc2.once('exit', () => resolve()));
      killProcessGroup(proc2, 'SIGTERM');
      await proc2Exit;
    } finally {
      client1.close();
      client2.close();
    }
  }, 45_000);
});
