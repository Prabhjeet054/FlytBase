import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  buildState,
  type Actor,
  type IncidentEvent,
  type IncidentEventType,
  type IncidentState,
  type SocketCommandReply,
} from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import { io as connectSocket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { Config } from '../config.js';
import type { EventStore } from '../events/eventStore.js';

const config: Config = {
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/live_incident',
  PUBLIC_BASE_URL: 'http://localhost:5173',
  OPERATOR_PASSCODE: 'change-me',
  SIM_API_KEY: 'change-me',
  SESSION_SECRET: 'change-me',
  UPLOAD_DIR: './data/uploads',
  PORT: 3001,
  HOST: '0.0.0.0',
};

function makeHarness(options?: {
  incidentId?: string;
  participantId?: string;
  role?: string;
  initialEvents?: IncidentEvent[];
  initialSnapshot?: { seq: number; state: IncidentState };
}) {
  const incidentId = options?.incidentId ?? randomUUID();
  const participantId = options?.participantId ?? randomUUID();
  const role = options?.role ?? 'field';
  const token = 'realtime-test-token';
  const tokenHash = createHash('sha256').update(token).digest('hex');

  const events: IncidentEvent[] = [...(options?.initialEvents ?? [])];
  const snapshots = new Map<
    number,
    { incidentId: string; seq: number; state: unknown; createdAt: bigint }
  >();
  if (options?.initialSnapshot) {
    snapshots.set(options.initialSnapshot.seq, {
      incidentId,
      seq: options.initialSnapshot.seq,
      state: options.initialSnapshot.state,
      createdAt: BigInt(1_000),
    });
  }
  const clientCommands = new Map<
    string,
    {
      id: string;
      incidentId: string;
      clientId: string;
      seq: number;
      type: string;
      createdAt: bigint;
    }
  >();
  const emitter = new EventEmitter();

  const prisma = {
    $queryRaw: async () => [{ ok: 1 }],
    incident: {
      findMany: async () => [{ id: incidentId }],
    },
    incidentSnapshot: {
      findFirst: async ({ where }: { where: { incidentId: string } }) => {
        const matching = Array.from(snapshots.values())
          .filter((s) => s.incidentId === where.incidentId)
          .sort((a, b) => b.seq - a.seq);
        return matching[0] ?? null;
      },
      upsert: async ({
        where,
        create,
      }: {
        where: { incidentId_seq: { incidentId: string; seq: number } };
        create: { incidentId: string; seq: number; state: unknown; createdAt: bigint };
      }) => {
        if (!snapshots.has(where.incidentId_seq.seq)) {
          snapshots.set(where.incidentId_seq.seq, create);
        }
        return snapshots.get(where.incidentId_seq.seq);
      },
    },
    clientCommand: {
      findUnique: async ({ where }: { where: { clientId: string } }) =>
        clientCommands.get(where.clientId) ?? null,
    },
    session: {
      findFirst: async ({ where }: { where: { tokenHash: string } }) => {
        if (where.tokenHash !== tokenHash) return null;
        return {
          id: randomUUID(),
          incidentId,
          participantId,
          revokedAt: null,
          participant: { id: participantId, leftAt: null, role },
          incident: { id: incidentId, status: 'active' },
        };
      },
    },
    participant: {
      findFirst: async () => ({ leftAt: null }),
      updateMany: async () => ({ count: 1 }),
    },
  } as unknown as PrismaClient;

  let appendQueue = Promise.resolve();
  const appendImpl = async (
    targetIncidentId: string,
    type: IncidentEventType,
    actor: Actor,
    occurredAt: number,
    payload: unknown,
    sideEffect?: (tx: unknown, event: IncidentEvent) => Promise<void>,
  ): Promise<IncidentEvent> => {
    const run = appendQueue.then(async () => {
      const seq = (events[events.length - 1]?.seq ?? 0) + 1;
      const prevHash = events[events.length - 1]?.hash ?? '';
      const event = {
        seq,
        incidentId: targetIncidentId,
        type,
        actor,
        occurredAt,
        recordedAt: occurredAt,
        prevHash,
        hash: `hash-${seq}`,
        payload,
      } as IncidentEvent;

      const tx = {
        clientCommand: {
          findUnique: async ({ where }: { where: { clientId: string } }) =>
            clientCommands.get(where.clientId) ?? null,
          create: async ({
            data,
          }: {
            data: {
              incidentId: string;
              clientId: string;
              seq: number;
              type: string;
              createdAt: bigint;
            };
          }) => {
            const row = { id: randomUUID(), ...data };
            clientCommands.set(data.clientId, row);
            return row;
          },
        },
      };

      await sideEffect?.(tx, event);
      events.push(event);
      emitter.emit('appended', event);
      return event;
    });
    appendQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const eventStore = {
    emitter,
    append: (
      targetIncidentId: string,
      type: IncidentEventType,
      actor: Actor,
      occurredAt: number,
      payload: unknown,
    ) => appendImpl(targetIncidentId, type, actor, occurredAt, payload),
    appendAnd: appendImpl,
    list: async (
      targetIncidentId: string,
      query: { afterSeq?: number; limit: number },
    ): Promise<IncidentEvent[]> => {
      return events
        .filter(
          (event) =>
            event.incidentId === targetIncidentId &&
            (query.afterSeq === undefined || event.seq > query.afterSeq),
        )
        .slice(0, query.limit);
    },
  } as unknown as EventStore;

  return {
    incidentId,
    participantId,
    token,
    events,
    snapshots,
    clientCommands,
    prisma,
    eventStore,
  };
}

function makeInviteEvents(incidentId: string, count: number, startSeq = 1): IncidentEvent[] {
  const list: IncidentEvent[] = [];
  for (let i = 0; i < count; i += 1) {
    const seq = startSeq + i;
    list.push({
      seq,
      incidentId,
      type: 'invite.revoked',
      actor: { kind: 'system', id: 'system' },
      occurredAt: seq * 100,
      recordedAt: seq * 100,
      prevHash: seq === 1 ? '' : `hash-${seq - 1}`,
      hash: `hash-${seq}`,
      payload: { inviteId: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}` },
    });
  }
  return list;
}

describe('server realtime protocol', () => {
  const apps: Array<{ close: () => Promise<void> }> = [];
  const sockets: Array<{ close: () => void }> = [];

  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.close());
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it('hydrates from latest snapshot + tail events, persists snapshot every 500 events, and sends 200-event catchup batches', async () => {
    const incidentId = randomUUID();
    const first500 = makeInviteEvents(incidentId, 500, 1);
    const tail = makeInviteEvents(incidentId, 10, 501);
    const snapshot500 = buildState(first500);
    const harness = makeHarness({
      incidentId,
      initialEvents: [...first500, ...tail],
      initialSnapshot: { seq: 500, state: snapshot500 },
    });

    const { app, projections } = await buildApp({
      config,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
    });
    apps.push(app);
    expect(projections.getProjection(incidentId)?.lastSeq).toBe(510);

    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const socket = connectSocket(baseUrl, {
      auth: { sessionToken: harness.token },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    sockets.push(socket);

    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    // Server emits participant.connected (seq 511) on socket connection
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Missing lastSeq -> receives snapshot
    const snapshotPromise = new Promise<{ state: IncidentState; lastSeq: number }>((resolve) => {
      socket.once('snapshot', resolve);
    });
    socket.emit('hello', {});
    const snap = await snapshotPromise;
    expect(snap.lastSeq).toBe(511);
    expect(snap.state.lastSeq).toBe(511);

    // lastSeq = 50 -> 461 missing events -> batches of 200, 200, 61
    const batches: Array<{ events: IncidentEvent[]; hasMore?: boolean }> = [];
    const caughtUp = new Promise<void>((resolve) => {
      const listener = (batch: { events: IncidentEvent[]; hasMore?: boolean }) => {
        batches.push(batch);
        if (!batch.hasMore) {
          socket.off('events.batch', listener);
          resolve();
        }
      };
      socket.on('events.batch', listener);
    });
    socket.emit('hello', { lastSeq: 50 });
    await caughtUp;

    expect(batches.map((b) => b.events.length)).toEqual([200, 200, 61]);
    expect(batches[0]?.events[0]?.seq).toBe(51);
    expect(batches[2]?.events[60]?.seq).toBe(511);

    // Append up to seq 1000 -> stores snapshot at seq 1000
    for (let seq = 512; seq <= 1_000; seq += 1) {
      await harness.eventStore.append(
        incidentId,
        'invite.revoked',
        { kind: 'system', id: 'system' },
        seq * 100,
        { inviteId: randomUUID() },
      );
    }
    await projections.flushSnapshots();
    expect(harness.snapshots.has(1_000)).toBe(true);
  });

  it('sends snapshot when client is more than 5,000 events behind', async () => {
    const incidentId = randomUUID();
    const events5010 = makeInviteEvents(incidentId, 5_010, 1);
    const snapshot5000 = buildState(events5010.slice(0, 5_000));
    const harness = makeHarness({
      incidentId,
      initialEvents: events5010,
      initialSnapshot: { seq: 5_000, state: snapshot5000 },
    });

    const { app } = await buildApp({
      config,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
    });
    apps.push(app);
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const socket = connectSocket(baseUrl, {
      auth: { sessionToken: harness.token },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const snapshotPromise = new Promise<{ state: IncidentState; lastSeq: number }>((resolve) => {
      socket.once('snapshot', resolve);
    });
    socket.emit('hello', { lastSeq: 5 });
    const snap = await snapshotPromise;
    expect(snap.lastSeq).toBe(5_011);
    expect(snap.state.lastSeq).toBe(5_011);
  });

  it('deduplicates client commands by clientId and enforces no_go permissions', async () => {
    const harness = makeHarness({ role: 'field' });
    const { app } = await buildApp({
      config,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
    });
    apps.push(app);
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const socket = connectSocket(baseUrl, {
      auth: { sessionToken: harness.token },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const broadcastSeqs: number[] = [];
    socket.on('incident-event', (event: IncidentEvent) => {
      broadcastSeqs.push(event.seq);
    });

    const clientId = randomUUID();
    const command = {
      clientId,
      type: 'message.send',
      payload: {
        audience: { type: 'all' },
        priority: 'normal',
        requiresAck: false,
        body: 'Arrived on scene',
        attachments: [],
      },
    };

    const emitCommand = (cmd: unknown) =>
      new Promise<SocketCommandReply>((resolve) => {
        socket.emit('command', cmd, resolve);
      });

    const [ack1, ack2] = await Promise.all([emitCommand(command), emitCommand(command)]);
    const ack3 = await emitCommand(command);

    expect(ack1).toEqual({ ok: true, clientId, seq: ack1.ok ? ack1.seq : -1 });
    expect(ack2).toEqual(ack1);
    expect(ack3).toEqual(ack1);

    const messageEvents = harness.events.filter((e) => e.type === 'message.sent');
    expect(messageEvents).toHaveLength(1);
    await vi.waitFor(() => {
      expect(broadcastSeqs).toContain(ack1.ok ? ack1.seq : -1);
    });

    // Field role cannot create a no_go annotation
    const forbiddenReply = await emitCommand({
      clientId: randomUUID(),
      type: 'annotation.submit',
      payload: {
        kind: 'polygon',
        category: 'no_go',
        label: 'Restricted',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 1],
              [0, 0],
            ],
          ],
        },
      },
    });
    expect(forbiddenReply).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('replies to ping with {t0, serverTime} and throttles presence.delta to max 1/s per incident', async () => {
    const harness = makeHarness();
    const { app } = await buildApp({
      config,
      prisma: harness.prisma,
      eventStore: harness.eventStore,
    });
    apps.push(app);
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const socket = connectSocket(baseUrl, {
      auth: { sessionToken: harness.token },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });

    const t0 = 123_456;
    const pingReply = await new Promise<{ t0: number; serverTime: number }>((resolve) => {
      socket.emit('ping', { t0 }, resolve);
    });
    expect(pingReply.t0).toBe(t0);
    expect(typeof pingReply.serverTime).toBe('number');

    const receivedDeltas: unknown[] = [];
    socket.on('presence.delta', (payload: unknown) => {
      receivedDeltas.push(payload);
    });

    // Emit 5 heartbeats within 50ms -> throttled to 1 immediate + 1 trailing (<= 2 over 1.2s)
    for (let i = 0; i < 5; i += 1) {
      socket.emit('heartbeat', {
        battery: 80 - i,
        charging: false,
        networkType: '4g',
        visibility: 'visible',
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(receivedDeltas.length).toBeLessThanOrEqual(1);

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(receivedDeltas.length).toBeGreaterThanOrEqual(1);
    expect(receivedDeltas.length).toBeLessThanOrEqual(2);
  });
});
