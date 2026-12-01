import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { type PrismaClient } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import type { IncidentEvent } from '@lir/shared';
import { registerApiRoutes } from './apiRoutes.js';
import { findSessionByToken } from './auth/incidentSession.js';
import type { Config } from './config.js';
import type { EventStore } from './events/eventStore.js';

export type AppOptions = {
  config: Config;
  prisma: PrismaClient;
  eventStore: EventStore;
};

declare module 'fastify' {
  interface FastifyInstance {
    eventStore: EventStore;
  }
}

export type BuiltApp = {
  app: FastifyInstance;
  io: Server;
};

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

  await app.register(cors, {
    credentials: true,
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

  registerApiRoutes(app, config, prisma, eventStore);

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

  io.use(async (socket, next) => {
    const token = socketSessionToken(socket.handshake.auth, socket.handshake.headers);
    if (!token) return next(new Error('Incident session authentication required.'));

    try {
      const session = await findSessionByToken(prisma, token);
      if (!session || session.participant.leftAt !== null || session.incident.status !== 'active') {
        return next(new Error('Incident session is invalid or inactive.'));
      }
      socket.data.incidentId = session.incidentId;
      socket.data.participantId = session.participantId;
      next();
    } catch (error) {
      app.log.error({ err: error }, 'socket authentication failed');
      next(new Error('Incident session authentication failed.'));
    }
  });

  io.on('connection', (socket) => {
    const incidentId = socket.data.incidentId;
    if (typeof incidentId === 'string') {
      void socket.join(`incident:${incidentId}`);
    } else {
      socket.disconnect(true);
    }
  });

  const publishIncidentEvent = (event: IncidentEvent) => {
    io.to(`incident:${event.incidentId}`).emit('incident-event', event);
    if (event.type === 'incident.ended') {
      io.in(`incident:${event.incidentId}`).disconnectSockets(true);
    }
    if (event.type === 'participant.left') {
      for (const socket of io.sockets.sockets.values()) {
        if (socket.data.participantId === event.payload.participantId) {
          socket.disconnect(true);
        }
      }
    }
  };
  eventStore.emitter.on('appended', publishIncidentEvent);

  app.addHook('onClose', async () => {
    eventStore.emitter.off('appended', publishIncidentEvent);
    await io.close();
  });

  return { app, io };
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
