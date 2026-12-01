import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { BuiltApp } from './app.js';
import type { Config } from './config.js';
import { EventStore } from './events/eventStore.js';

const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/live_incident';

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const envFile = readFileSync(new URL('../../../.env', import.meta.url), 'utf8');
    const line = envFile.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
    const value = line?.slice('DATABASE_URL='.length).trim();
    if (value) return value;
  } catch {
    // No .env file; use the local compose default.
  }
  return LOCAL_DATABASE_URL;
}

const config: Config = {
  DATABASE_URL: databaseUrl(),
  PUBLIC_BASE_URL: 'http://localhost:5173',
  OPERATOR_PASSCODE: 'integration-operator-passcode',
  SIM_API_KEY: 'integration-simulator-key',
  SESSION_SECRET: 'integration-session-secret',
  UPLOAD_DIR: './data/uploads',
  PORT: 3001,
  HOST: '0.0.0.0',
};

describe('operator API against Postgres', () => {
  let prisma: PrismaClient | undefined;
  let built: BuiltApp | undefined;

  beforeAll(async () => {
    const client = new PrismaClient({ datasources: { db: { url: config.DATABASE_URL } } });
    try {
      await client.$queryRaw`SELECT 1`;
    } catch {
      await client.$disconnect();
      return;
    }
    prisma = client;
    built = await buildApp({
      config,
      prisma,
      eventStore: new EventStore(prisma),
    });
  });

  afterAll(async () => {
    await built?.app.close();
    await prisma?.$disconnect();
  });

  it('rejects invalid authentication and persists creation events at sequences 1 and 2', async ({
    skip,
  }) => {
    if (!prisma || !built) skip();

    const { app } = built!;
    const wrongPasscode = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: 'wrong-passcode' },
    });
    expect(wrongPasscode.statusCode).toBe(401);

    const unauthorizedList = await app.inject({ method: 'GET', url: '/api/ops/incidents' });
    expect(unauthorizedList.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    expect(login.statusCode).toBe(200);
    const setCookie = login.headers['set-cookie'];
    if (typeof setCookie !== 'string') throw new Error('Expected operator session cookie');

    const created = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: setCookie.split(';', 1)[0] },
      payload: {
        title: `Warehouse fire integration ${randomUUID()}`,
        type: 'fire',
        location: { lat: 37.4, lng: -121.9 },
        siteId: 'chemical-site',
      },
    });
    expect(created.statusCode).toBe(201);
    const { incident } = created.json<{ incident: { id: string } }>();

    const events = await prisma!.event.findMany({
      where: { incidentId: incident.id },
      orderBy: { seq: 'asc' },
    });
    expect(events.map(({ seq, type }) => ({ seq, type }))).toEqual([
      { seq: 1, type: 'incident.created' },
      { seq: 2, type: 'participant.joined' },
    ]);
  });
});
