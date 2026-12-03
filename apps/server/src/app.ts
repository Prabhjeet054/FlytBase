import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { type PrismaClient } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { pendingUrgentFor, type IncidentEvent } from '@lir/shared';
import { z } from 'zod';
import { registerAnnotationRoutes } from './annotations/annotationRoutes.js';
import { registerPhotoRoutes } from './media/photoUploads.js';
import { registerApiRoutes } from './apiRoutes.js';
import { findSessionByToken } from './auth/incidentSession.js';
import type { Config } from './config.js';
import { CsiGateway } from './csi/index.js';
import type { EventStore } from './events/eventStore.js';
import { handleSocketCommand } from './realtime/commands.js';
import { PresenceDeltaBroadcaster, parseHeartbeatPayload } from './realtime/presence.js';
import { IncidentProjectionManager } from './realtime/projections.js';
import { droneStreamRoom } from './realtime/rooms.js';
import { PrioritySendScheduler } from './realtime/scheduler.js';
import { FrameArchive } from './csi/frameArchive.js';
import { DroneRequestWatcher } from './droneRequests/droneRequestWatcher.js';
import { UrgentEscalator } from './messaging/urgentEscalator.js';
import { registerVoiceRoutes } from './media/voiceNotes.js';
import { PhoneLiveShares } from './liveShare/phoneLive.js';

export type AppOptions = {
  config: Config;
  prisma: PrismaClient;
  eventStore: EventStore;
  csiOptions?: {
    now?: () => number;
    telemetryLogIntervalMs?: number;
    linkLossTimeoutMs?: number;
    linkCheckIntervalMs?: number;
    autoStartWatchdog?: boolean;
  };
};

declare module 'fastify' {
  interface FastifyInstance {
    eventStore: EventStore;
  }
}

export type BuiltApp = {
  app: FastifyInstance;
  io: Server;
  projections: IncidentProjectionManager;
  scheduler: PrioritySendScheduler;
  csi: CsiGateway;
};

const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 15_000;
const DISCONNECT_EVENT_DEBOUNCE_MS = 15_000;

export async function buildApp(options: AppOptions): Promise<BuiltApp> {
  const app = Fastify({
    logger: {
      level: 'info',
      base: { service: 'server' },
      serializers: {
        req(request) {
          return {
            method: request.method,
            url: request.url?.split('?')[0],
            host: request.headers.host,
            remoteAddress: request.ip,
          };
        },
      },
    },
  });
  const { config, prisma, eventStore } = options;
  app.decorate('eventStore', eventStore);
  app.decorateRequest('incidentSession', null);
  const projections = new IncidentProjectionManager(prisma, eventStore, app.log);
  await projections.hydrateActiveIncidents();

  await app.register(cors, {
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    origin(origin, callback) {
      callback(null, origin === config.PUBLIC_BASE_URL);
    },
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        connectSrc: ["'self'", 'https://tiles.openfreemap.org'],
        fontSrc: ["'self'", 'data:', 'https://tiles.openfreemap.org'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://tiles.openfreemap.org'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", 'https://tiles.openfreemap.org'],
        workerSrc: ["'self'", 'blob:'],
      },
    },
  });

  const scheduler = new PrioritySendScheduler();
  const csi = new CsiGateway({
    simApiKey: config.SIM_API_KEY,
    prisma,
    eventStore,
    getScheduler: () => scheduler,
    logger: app.log,
    uploadDir: config.UPLOAD_DIR,
    ...(options.csiOptions ?? {}),
  });
  registerApiRoutes(
    app,
    config,
    prisma,
    eventStore,
    () => scheduler,
    () => csi,
  );
  registerAnnotationRoutes(app, prisma, eventStore, projections);
  registerPhotoRoutes(app, prisma, eventStore, projections, config.UPLOAD_DIR);
  registerVoiceRoutes(app, prisma, config.UPLOAD_DIR);
  const phoneLive = new PhoneLiveShares({
    eventStore,
    projections,
    enqueueFrame: (incidentId, frame) => scheduler.enqueueVideoFrame(incidentId, frame),
    archive: new FrameArchive(config.UPLOAD_DIR, prisma, eventStore),
  });

  const urgentEscalator = new UrgentEscalator({
    eventStore,
    projections,
    pushUrgent: (participantId, message) => {
      for (const socketId of participantSockets.get(participantId) ?? []) {
        io.sockets.sockets
          .get(socketId)
          ?.emit('urgent.pending', { messages: [message], escalated: true });
      }
    },
  });

  const droneRequestWatcher = new DroneRequestWatcher({ eventStore, projections });

  app.get('/health', async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { ok: true, service: 'server', db: 'ok' };
    } catch (error) {
      app.log.error({ err: error }, 'database health check failed');
      reply.code(503);
      return { ok: false, service: 'server' };
    }
  });

  const io = new Server(app.server, {
    cors: { origin: config.PUBLIC_BASE_URL },
  });
  csi.attach(app.server);
  const presenceBroadcaster = new PresenceDeltaBroadcaster(io);

  io.use(async (socket, next) => {
    const token = socketSessionToken(socket.handshake.auth, socket.handshake.headers);
    if (!token) return next(new Error('Incident session authentication required.'));

    try {
      const session = await findSessionByToken(prisma, token);
      if (
        !session ||
        session.revokedAt !== null ||
        session.participant.leftAt !== null ||
        session.incident.status !== 'active'
      ) {
        return next(new Error('Incident session is invalid or inactive.'));
      }
      socket.data.incidentId = session.incidentId;
      socket.data.participantId = session.participantId;
      socket.data.role = session.participant.role;
      next();
    } catch (error) {
      app.log.error({ err: error }, 'socket authentication failed');
      next(new Error('Incident session authentication failed.'));
    }
  });

  io.on('connection', (socket) => {
    const incidentId = socket.data.incidentId;
    const participantId = socket.data.participantId;
    if (typeof incidentId !== 'string' || typeof participantId !== 'string') {
      socket.disconnect(true);
      return;
    }

    void socket.join(`incident:${incidentId}`);
    // Urgent orders still to acknowledge reach a (re)connecting device first:
    // the socket joins the event fan-out, and hello is answered, only after.
    const urgentFirst = projections
      .getOrLoad(incidentId)
      .then((state) => {
        const urgent = pendingUrgentFor(state, participantId);
        if (urgent.length > 0) socket.emit('urgent.pending', { messages: urgent });
      })
      .catch((error: unknown) => app.log.error({ err: error, incidentId }, 'urgent push failed'))
      .finally(() => {
        if (socket.connected) scheduler.registerSocket(socket);
      });

    socket.on('hello', (payload: unknown) => {
      void urgentFirst
        .then(() => projections.handleHello(socket, payload))
        .catch((error: unknown) => {
          app.log.error({ err: error, incidentId }, 'socket hello failed');
        });
    });

    socket.on('events.fetch', (payload: unknown) => {
      void projections.handleFetchRange(socket, payload).catch((error: unknown) => {
        app.log.error({ err: error, incidentId }, 'socket events.fetch failed');
      });
    });

    socket.on('command', (payload: unknown, ack?: unknown) => {
      void handleSocketCommand(
        {
          prisma,
          eventStore,
          projections,
          logger: app.log,
          onLivePosition: (id, live, fromSocketId) =>
            scheduler.enqueueLivePosition(id, live, fromSocketId),
        },
        socket,
        payload,
        typeof ack === 'function' ? (ack as (reply: unknown) => void) : undefined,
      );
    });

    const connectedSockets = participantSockets.get(participantId) ?? new Set<string>();
    const alreadyConnected = connectedSockets.size > 0;
    const pendingDisconnect = disconnectTimers.get(participantId);
    if (pendingDisconnect) {
      clearTimeout(pendingDisconnect);
      disconnectTimers.delete(participantId);
    }
    connectedSockets.add(socket.id);
    participantSockets.set(participantId, connectedSockets);

    const shouldEmitConnected = !alreadyConnected;
    void queuePresenceOperation(participantId, async () => {
      if (removedParticipants.has(participantId) || endedIncidents.has(incidentId)) {
        socket.disconnect(true);
        return;
      }
      const now = Date.now();
      const updated = await prisma.participant.updateMany({
        where: { id: participantId, incidentId, leftAt: null },
        data: {
          presenceStatus: 'connected',
          lastHeartbeatAt: BigInt(now),
          lastSeenAt: BigInt(now),
        },
      });
      if (updated.count === 0) {
        socket.disconnect(true);
        return;
      }
      if (shouldEmitConnected && participantEventStatus.get(participantId) !== 'connected') {
        await eventStore.append(
          incidentId,
          'participant.connected',
          { kind: 'participant', id: participantId },
          now,
          { participantId, at: now },
        );
        participantEventStatus.set(participantId, 'connected');
      }
    });

    let lastHeartbeatAt = Date.now();
    socket.on('ping', (payload: unknown, ack?: unknown) => {
      const t0 =
        typeof payload === 'object' &&
        payload !== null &&
        't0' in payload &&
        typeof payload.t0 === 'number'
          ? payload.t0
          : Date.now();
      const reply = { t0, serverTime: Date.now() };
      if (typeof ack === 'function') {
        (ack as (value: typeof reply) => void)(reply);
      } else {
        socket.emit('pong', reply);
      }
    });

    socket.on('heartbeat', (payload: unknown) => {
      lastHeartbeatAt = Date.now();
      const parsedHeartbeat = parseHeartbeatPayload(payload);
      const batteryPercent = parsedHeartbeat.battery;
      scheduler.updateClientMetrics(socket.id, {
        downlinkMbps: parsedHeartbeat.downlinkMbps,
        rttMs: parsedHeartbeat.rttMs,
        quality: parsedHeartbeat.quality,
      });
      presenceBroadcaster.record(incidentId, {
        participantId,
        presence: 'connected',
        lastSeenAt: lastHeartbeatAt,
        ...parsedHeartbeat,
      });
      void queuePresenceOperation(participantId, async () => {
        const updated = await prisma.participant.updateMany({
          where: { id: participantId, incidentId, leftAt: null },
          data: {
            presenceStatus: 'connected',
            lastHeartbeatAt: BigInt(lastHeartbeatAt),
            lastSeenAt: BigInt(lastHeartbeatAt),
            ...(batteryPercent === undefined ? {} : { batteryPercent }),
          },
        });
        if (updated.count === 0) socket.disconnect(true);
      });
    });

    socket.on('drone.video.subscribe', (payload: unknown) => {
      const parsed = z
        .object({ droneId: z.string().uuid(), streamId: z.string().min(1).max(16) })
        .safeParse(payload);
      if (!parsed.success) return;
      const { droneId, streamId } = parsed.data;
      void socket.join(droneStreamRoom(incidentId, droneId, streamId));
      scheduler.deliverCachedFrame(socket.id, droneId, streamId);
    });

    socket.on('drone.video.unsubscribe', (payload: unknown) => {
      const parsed = z
        .object({ droneId: z.string().uuid(), streamId: z.string().min(1).max(16) })
        .safeParse(payload);
      if (!parsed.success) return;
      void socket.leave(droneStreamRoom(incidentId, parsed.data.droneId, parsed.data.streamId));
    });

    // Phone live view: CSI binary frames with this participant as the source.
    socket.on('live_share.frame', (payload: unknown, ack?: unknown) => {
      void phoneLive
        .handleFrame(incidentId, participantId, payload)
        .then((result) => {
          if (typeof ack === 'function') (ack as (value: unknown) => void)(result);
        })
        .catch((error: unknown) => {
          app.log.error({ err: error, incidentId }, 'phone live frame failed');
          if (typeof ack === 'function')
            (ack as (value: unknown) => void)({ ok: false, code: 'error' });
        });
    });

    socket.on('video.still.request', (payload: unknown) => {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'droneId' in payload &&
        typeof payload.droneId === 'string'
      ) {
        const streamId =
          'streamId' in payload && typeof payload.streamId === 'string'
            ? payload.streamId
            : undefined;
        scheduler.requestVideoStill(socket.id, payload.droneId);
        csi.noteSnapshotRequest(incidentId, payload.droneId, streamId);
      }
    });

    const heartbeatWatch = setInterval(() => {
      if (Date.now() - lastHeartbeatAt > HEARTBEAT_TIMEOUT_MS) socket.disconnect(true);
    }, HEARTBEAT_INTERVAL_MS);
    socket.once('disconnect', () => {
      clearInterval(heartbeatWatch);
      scheduler.unregisterSocket(socket.id);
      const remainingSockets = participantSockets.get(participantId);
      remainingSockets?.delete(socket.id);
      if (remainingSockets && remainingSockets.size > 0) return;
      participantSockets.delete(participantId);
      // A live view never outlives the page sending it.
      if (!closing) {
        void phoneLive
          .stopForParticipant(incidentId, participantId, 'disconnected')
          .catch((error: unknown) => {
            app.log.error({ err: error, incidentId }, 'stopping live view failed');
          });
      }
      if (closing || removedParticipants.has(participantId) || endedIncidents.has(incidentId))
        return;

      const timer = setTimeout(() => {
        if (disconnectTimers.get(participantId) === timer) {
          disconnectTimers.delete(participantId);
        }
        if (
          closing ||
          participantSockets.get(participantId)?.size ||
          removedParticipants.has(participantId) ||
          endedIncidents.has(incidentId)
        ) {
          return;
        }
        void queuePresenceOperation(participantId, async () => {
          if (
            participantSockets.get(participantId)?.size ||
            removedParticipants.has(participantId) ||
            endedIncidents.has(incidentId)
          ) {
            return;
          }
          const participant = await prisma.participant.findFirst({
            where: { id: participantId, incidentId },
            select: { leftAt: true },
          });
          if (!participant || participant.leftAt !== null) return;
          if (participantEventStatus.get(participantId) === 'disconnected') return;
          const at = Date.now();
          await eventStore.append(
            incidentId,
            'participant.disconnected',
            { kind: 'participant', id: participantId },
            at,
            { participantId, at },
          );
          participantEventStatus.set(participantId, 'disconnected');
        });
      }, DISCONNECT_EVENT_DEBOUNCE_MS);
      disconnectTimers.set(participantId, timer);

      void queuePresenceOperation(participantId, async () => {
        await prisma.participant.updateMany({
          where: { id: participantId, incidentId, leftAt: null },
          data: { presenceStatus: 'disconnected' },
        });
      });
    });
  });

  const participantSockets = new Map<string, Set<string>>();
  const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const participantEventStatus = new Map<string, 'connected' | 'disconnected'>();
  const presenceOperations = new Map<string, Promise<void>>();
  const removedParticipants = new Set<string>();
  const endedIncidents = new Set<string>();
  let closing = false;

  function queuePresenceOperation(participantId: string, operation: () => Promise<void>) {
    const previous = presenceOperations.get(participantId) ?? Promise.resolve();
    const queued = previous
      .catch((error: unknown) => {
        app.log.error({ err: error, participantId }, 'previous presence update failed');
      })
      .then(operation);
    presenceOperations.set(participantId, queued);
    void queued.then(
      () => {
        if (presenceOperations.get(participantId) === queued) {
          presenceOperations.delete(participantId);
        }
      },
      (error: unknown) => {
        app.log.error({ err: error, participantId }, 'presence update failed');
        if (presenceOperations.get(participantId) === queued) {
          presenceOperations.delete(participantId);
        }
      },
    );
    return queued;
  }

  const publishIncidentEvent = (event: IncidentEvent) => {
    projections.applyAppendedEvent(event);
    urgentEscalator.handleEvent(event);
    if (event.type === 'ownership.transferred') {
      for (const socket of io.sockets.sockets.values()) {
        if (socket.data.incidentId !== event.incidentId) continue;
        if (socket.data.participantId === event.payload.toParticipantId) {
          socket.data.role = 'owner';
          scheduler.updateRole(socket.id, 'owner');
        } else if (socket.data.participantId === event.payload.fromParticipantId) {
          socket.data.role = 'commander';
          scheduler.updateRole(socket.id, 'commander');
        }
      }
    }
    scheduler.enqueueIncidentEvent(event);
    if (event.type === 'drone_request.created' || event.type === 'drone_request.updated') {
      csi.notifyDroneRequest(event);
    }
    droneRequestWatcher.handleEvent(event);
    if (event.type === 'incident.ended') {
      endedIncidents.add(event.incidentId);
      const room = `incident:${event.incidentId}`;
      for (const socket of io.sockets.sockets.values()) {
        if (
          socket.rooms.has(room) &&
          socket.data.role !== 'owner' &&
          socket.data.role !== 'operator'
        ) {
          socket.disconnect(true);
        }
      }
    }
    if (event.type === 'participant.left') {
      removedParticipants.add(event.payload.participantId);
      for (const socket of io.sockets.sockets.values()) {
        if (socket.data.participantId === event.payload.participantId) {
          socket.disconnect(true);
        }
      }
    }
  };
  eventStore.emitter.on('appended', publishIncidentEvent);

  app.addHook('onClose', async () => {
    closing = true;
    phoneLive.close();
    urgentEscalator.close();
    droneRequestWatcher.close();
    for (const timer of disconnectTimers.values()) clearTimeout(timer);
    disconnectTimers.clear();
    scheduler.close();
    presenceBroadcaster.close();
    eventStore.emitter.off('appended', publishIncidentEvent);
    await projections.flushSnapshots();
    await csi.close();
    await io.close();
  });

  return { app, io, projections, scheduler, csi };
}

function socketSessionToken(
  auth: Record<string, unknown> | undefined,
  headers: Record<string, string | string[] | undefined>,
): string | null {
  const authToken = auth?.sessionToken ?? auth?.token;
  if (typeof authToken === 'string' && /^[A-Za-z0-9_-]+$/.test(authToken)) return authToken;

  const authorization = headers.authorization;
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  const bearerToken =
    typeof header === 'string' ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(header)?.[1] : null;
  if (bearerToken) return bearerToken;

  const cookieHeader = headers.cookie;
  const cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
  return (
    cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('incident_session='))
      ?.slice('incident_session='.length) ?? null
  );
}
