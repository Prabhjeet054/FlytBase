import cors from '@fastify/cors';
import { type PrismaClient } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { registerApiRoutes } from './apiRoutes.js';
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
    },
  });
  const { config, prisma, eventStore } = options;
  app.decorate('eventStore', eventStore);

  await app.register(cors, {
    credentials: true,
    origin(origin, callback) {
      callback(null, origin === config.PUBLIC_BASE_URL);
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

  app.addHook('onClose', async () => {
    await io.close();
  });

  return { app, io };
}
