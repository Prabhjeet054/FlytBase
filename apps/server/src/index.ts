import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPrismaClient } from './db.js';
import { EventStore } from './events/eventStore.js';

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const prisma = createPrismaClient(config.DATABASE_URL);
const eventStore = new EventStore(prisma);
const { app } = await buildApp({ config, prisma, eventStore });

let closing = false;

async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    await prisma.$disconnect();
  } catch (error) {
    app.log.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
  process.exit(0);
}

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});
process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

try {
  await app.listen({ port: config.PORT, host: config.HOST });
} catch (error) {
  app.log.error({ err: error }, 'failed to listen');
  await prisma.$disconnect();
  process.exit(1);
}
