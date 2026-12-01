import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { IncidentEvent } from '@lir/shared';
import { io as connectSocket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import { EventStore } from './events/eventStore.js';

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

function prismaMock(query: () => Promise<unknown>): PrismaClient {
  return { $queryRaw: query } as unknown as PrismaClient;
}

describe('GET /health', () => {
  const apps: Array<{ close: () => Promise<void> }> = [];
  const sockets: Array<{ close: () => void }> = [];

  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.close());
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it('reports ok when the database answers', async () => {
    const prisma = prismaMock(async () => [{ ok: 1 }]);
    const { app } = await buildApp({
      config,
      prisma,
      eventStore: new EventStore(prisma),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: config.PUBLIC_BASE_URL },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, service: 'server', db: 'ok' });
    expect(response.headers['access-control-allow-origin']).toBe(config.PUBLIC_BASE_URL);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    const policy = response.headers['content-security-policy'];
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain('https://tiles.openfreemap.org');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('returns 503 when the database check fails and hides other origins', async () => {
    const prisma = prismaMock(async () => {
      throw new Error('db down');
    });
    const { app } = await buildApp({
      config,
      prisma,
      eventStore: new EventStore(prisma),
    });
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'http://evil.example' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ ok: false, service: 'server' });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('requires a valid socket session and joins only its incident room', async () => {
    const token = 'socket-session-token';
    const otherToken = 'other-socket-session-token';
    const incidentId = '8205bd02-634e-41de-bfc4-5a4ec8ea6a40';
    const participantId = '35c8b329-995d-4094-bbda-ddc46d41ac34';
    const otherIncidentId = '6f800c52-5852-4c65-99a2-1c0861e23a4c';
    const otherParticipantId = '61a7043e-f4b4-4bd0-8d83-efc4a5fa1437';
    const session = {
      id: '98d4523e-01b7-40b1-bc50-93f22b0ad068',
      incidentId,
      participantId,
      revokedAt: null,
      participant: { id: participantId, leftAt: null },
      incident: { id: incidentId, status: 'active' },
    };
    const otherSession = {
      ...session,
      id: '930e6f4a-af57-4efb-9519-77127388bcef',
      incidentId: otherIncidentId,
      participantId: otherParticipantId,
      participant: { id: otherParticipantId, leftAt: null },
      incident: { id: otherIncidentId, status: 'active' },
    };
    const sessions = new Map([
      [createHash('sha256').update(token).digest('hex'), session],
      [createHash('sha256').update(otherToken).digest('hex'), otherSession],
    ]);
    const findFirst = vi.fn(
      async ({ where }: { where: { tokenHash: string } }) => sessions.get(where.tokenHash) ?? null,
    );
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      $queryRaw: async () => [{ ok: 1 }],
      session: { findFirst },
      participant: {
        findFirst: async () => ({ leftAt: null }),
        updateMany,
      },
    } as unknown as PrismaClient;
    const append = vi.fn(async () => undefined);
    const eventStore = {
      append,
      emitter: new EventEmitter(),
    } as unknown as EventStore;
    const { app, io } = await buildApp({
      config,
      prisma,
      eventStore,
    });
    apps.push(app);
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const unauthorized = connectSocket(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 2_000,
    });
    sockets.push(unauthorized);
    const rejection = await new Promise<Error>((resolve, reject) => {
      unauthorized.once('connect_error', resolve);
      unauthorized.once('connect', () => reject(new Error('Unauthenticated socket connected')));
    });
    expect(rejection.message).toContain('Incident session authentication required');

    const authorized = connectSocket(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      timeout: 2_000,
    });
    sockets.push(authorized);
    await new Promise<void>((resolve, reject) => {
      authorized.once('connect', resolve);
      authorized.once('connect_error', reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prisma.session.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tokenHash: createHash('sha256').update(token).digest('hex'),
        },
        include: { participant: true, incident: true },
      }),
    );
    expect(append).toHaveBeenCalledWith(
      incidentId,
      'participant.connected',
      { kind: 'participant', id: participantId },
      expect.any(Number),
      { participantId, at: expect.any(Number) },
    );
    authorized.emit('heartbeat', { batteryPercent: 78 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: participantId, incidentId, leftAt: null },
        data: expect.objectContaining({ presenceStatus: 'connected', batteryPercent: 78 }),
      }),
    );

    const authorizedSocketId = authorized.id;
    if (!authorizedSocketId) throw new Error('Expected the authorized socket to have an id');
    const serverSocket = io.sockets.sockets.get(authorizedSocketId);
    expect(serverSocket?.rooms).toContain(`incident:${incidentId}`);
    expect(serverSocket?.rooms).not.toContain(`incident:${otherIncidentId}`);
    authorized.emit('join-incident', otherIncidentId);
    authorized.emit('join-room', `incident:${otherIncidentId}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(serverSocket?.rooms).not.toContain(`incident:${otherIncidentId}`);

    const otherIncidentSocket = connectSocket(baseUrl, {
      auth: { token: otherToken },
      transports: ['websocket'],
      reconnection: false,
      timeout: 2_000,
    });
    sockets.push(otherIncidentSocket);
    await new Promise<void>((resolve, reject) => {
      otherIncidentSocket.once('connect', resolve);
      otherIncidentSocket.once('connect_error', reject);
    });

    const receivedByA: IncidentEvent[] = [];
    const receivedByB: IncidentEvent[] = [];
    authorized.on('incident-event', (event: IncidentEvent) => receivedByA.push(event));
    otherIncidentSocket.on('incident-event', (event: IncidentEvent) => receivedByB.push(event));
    const eventA: IncidentEvent = {
      seq: 1,
      incidentId,
      type: 'participant.updated',
      actor: { kind: 'participant', id: participantId },
      occurredAt: 1,
      recordedAt: 1,
      prevHash: '',
      hash: 'a'.repeat(64),
      payload: { participantId, joinMs: 120 },
    };
    const eventB: IncidentEvent = {
      ...eventA,
      incidentId: otherIncidentId,
      actor: { kind: 'participant', id: otherParticipantId },
      payload: { participantId: otherParticipantId, joinMs: 240 },
    };
    eventStore.emitter.emit('appended', eventA);
    eventStore.emitter.emit('appended', eventB);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(receivedByA.map((event) => event.incidentId)).toEqual([incidentId]);
    expect(receivedByB.map((event) => event.incidentId)).toEqual([otherIncidentId]);

    const leftEvent: IncidentEvent = {
      ...eventB,
      type: 'participant.left',
      payload: { participantId: otherParticipantId, leftAt: 300 },
    };
    const otherSocketId = otherIncidentSocket.id;
    if (!otherSocketId) throw new Error('Expected the second socket to have an id');
    eventStore.emitter.emit('appended', leftEvent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(io.sockets.sockets.has(otherSocketId)).toBe(false);
    eventStore.emitter.emit('appended', {
      ...eventA,
      type: 'participant.left',
      payload: { participantId, leftAt: 400 },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(io.sockets.sockets.has(authorizedSocketId)).toBe(false);
  });

  it('delivers the close event and disconnects everyone except the transferred owner', async () => {
    const incidentId = '8205bd02-634e-41de-bfc4-5a4ec8ea6a40';
    const oldOwnerId = '35c8b329-995d-4094-bbda-ddc46d41ac34';
    const nextOwnerId = '61a7043e-f4b4-4bd0-8d83-efc4a5fa1437';
    const fieldId = '6f800c52-5852-4c65-99a2-1c0861e23a4c';
    const tokens = ['old-owner-token', 'next-owner-token', 'field-token'];
    const incident = { id: incidentId, status: 'active', ownerParticipantId: oldOwnerId };
    const sessionRows = tokens.map((token, index) => {
      const participantId = [oldOwnerId, nextOwnerId, fieldId][index]!;
      return [
        createHash('sha256').update(token).digest('hex'),
        {
          id: `session-${index}`,
          incidentId,
          participantId,
          revokedAt: null,
          participant: {
            id: participantId,
            leftAt: null,
            role: index === 0 ? 'owner' : 'field',
          },
          incident,
        },
      ] as const;
    });
    const sessionRowsByHash = new Map(sessionRows);
    const prisma = {
      session: {
        findFirst: vi.fn(
          async ({ where }: { where: { tokenHash: string } }) =>
            sessionRowsByHash.get(where.tokenHash) ?? null,
        ),
      },
      participant: { updateMany: vi.fn(async () => ({ count: 1 })) },
    } as unknown as PrismaClient;
    const emitter = new EventEmitter();
    const eventStore = {
      append: vi.fn(async () => undefined),
      emitter,
    } as unknown as EventStore;
    const { app } = await buildApp({ config, prisma, eventStore });
    apps.push(app);
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const connect = (token: string) => {
      const socket = connectSocket(baseUrl, {
        auth: { sessionToken: token },
        transports: ['websocket'],
        reconnection: false,
        timeout: 2_000,
      });
      sockets.push(socket);
      return socket;
    };
    const waitForConnection = (socket: ReturnType<typeof connect>) =>
      new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
    const oldOwner = connect(tokens[0]!);
    const nextOwner = connect(tokens[1]!);
    const field = connect(tokens[2]!);
    await Promise.all([oldOwner, nextOwner, field].map(waitForConnection));

    const transferEvent: IncidentEvent = {
      seq: 1,
      incidentId,
      type: 'ownership.transferred',
      actor: { kind: 'participant', id: nextOwnerId },
      occurredAt: 1,
      recordedAt: 1,
      prevHash: '',
      hash: 'b'.repeat(64),
      payload: { fromParticipantId: oldOwnerId, toParticipantId: nextOwnerId },
    };
    emitter.emit('appended', transferEvent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const endedEvent: IncidentEvent = {
      seq: 2,
      incidentId,
      type: 'incident.ended',
      actor: { kind: 'participant', id: nextOwnerId },
      occurredAt: 2,
      recordedAt: 2,
      prevHash: transferEvent.hash,
      hash: 'c'.repeat(64),
      payload: { endedAt: 2, closedBy: 'Day commander' },
    };
    const ownerReceivedEnd = new Promise<IncidentEvent>((resolve) =>
      nextOwner.once('incident-event', resolve),
    );
    const oldOwnerDisconnected = new Promise<void>((resolve) =>
      oldOwner.once('disconnect', () => resolve()),
    );
    const fieldDisconnected = new Promise<void>((resolve) =>
      field.once('disconnect', () => resolve()),
    );
    emitter.emit('appended', endedEvent);
    await Promise.all([ownerReceivedEnd, oldOwnerDisconnected, fieldDisconnected]);

    expect(nextOwner.connected).toBe(true);
    expect(oldOwner.connected).toBe(false);
    expect(field.connected).toBe(false);
  });
});
