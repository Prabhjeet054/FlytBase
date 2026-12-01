import type { PrismaClient } from '@prisma/client';
import { afterEach, describe, expect, it } from 'vitest';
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

  afterEach(async () => {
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
});
