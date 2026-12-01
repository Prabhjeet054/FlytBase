import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import { EventRejected } from './events/errors.js';
import { EventStore } from './events/eventStore.js';

const execFileAsync = promisify(execFile);
const serverRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const LOCAL_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/live_incident';

function baseDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? readDatabaseUrlFromEnvFile() ?? LOCAL_DATABASE_URL;
  const url = new URL(raw);
  url.searchParams.delete('schema');
  url.searchParams.delete('connection_limit');
  url.searchParams.delete('pool_timeout');
  return url.toString();
}

function readDatabaseUrlFromEnvFile(): string | undefined {
  try {
    const envFile = readFileSync(new URL('../../../.env', import.meta.url), 'utf8');
    const line = envFile.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
    const value = line?.slice('DATABASE_URL='.length).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

describe('server integration', () => {
  const schema = `lir_${randomBytes(4).toString('hex')}`;
  const baseUrl = baseDatabaseUrl();
  const databaseUrl = new URL(baseUrl);
  databaseUrl.searchParams.set('schema', schema);
  databaseUrl.searchParams.set('connection_limit', '60');
  databaseUrl.searchParams.set('pool_timeout', '30');

  let admin: PrismaClient;
  let prisma: PrismaClient;
  let store: EventStore;
  let app: Awaited<ReturnType<typeof buildApp>>['app'] | undefined;

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: baseUrl } } });
    await connectOrStartPostgres(admin);
    await execFileAsync(
      fileURLToPath(new URL('../node_modules/.bin/prisma', import.meta.url)),
      ['migrate', 'deploy'],
      {
        cwd: serverRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
      },
    );
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl.toString() } } });
    const [current] = await prisma.$queryRaw<
      Array<{ schema: string }>
    >`SELECT current_schema() AS schema`;
    expect(current?.schema).toBe(schema);
    store = new EventStore(prisma);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });

  it('assigns seq 1, 2, 3 and 50 unique gapless seqs under concurrency', async () => {
    const sequential = await createIncident(prisma);
    for (const expected of [1, 2, 3]) {
      const event = await appendInvite(store, sequential.incidentId);
      expect(event.seq).toBe(expected);
    }

    const concurrent = await createIncident(prisma);
    const appended = await Promise.all(
      Array.from({ length: 50 }, () => appendInvite(store, concurrent.incidentId)),
    );
    const seqs = appended.map((event) => event.seq).sort((left, right) => left - right);
    expect(new Set(seqs).size).toBe(50);
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    expect(await store.verifyChain(concurrent.incidentId)).toEqual({ ok: true });
  }, 30_000);

  it('links prevHash to the previous hash', async () => {
    const { incidentId } = await createIncident(prisma);
    const first = await appendInvite(store, incidentId);
    const second = await appendInvite(store, incidentId);
    const third = await appendInvite(store, incidentId);
    expect(first.prevHash).toBe('');
    expect(second.prevHash).toBe(first.hash);
    expect(third.prevHash).toBe(second.hash);
    expect(await store.verifyChain(incidentId)).toEqual({ ok: true });
  });

  it('rejects raw UPDATE and DELETE on Event', async () => {
    const { incidentId } = await createIncident(prisma);
    await appendInvite(store, incidentId);
    await expect(
      prisma.$executeRaw`UPDATE "Event" SET hash = 'edited' WHERE "incidentId" = ${incidentId}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.$executeRaw`DELETE FROM "Event" WHERE "incidentId" = ${incidentId}::uuid`,
    ).rejects.toThrow(/append-only/);
  });

  it('reports the seq whose payload was edited after the trigger is disabled', async () => {
    const { incidentId } = await createIncident(prisma);
    await appendInvite(store, incidentId);
    await appendInvite(store, incidentId);
    await appendInvite(store, incidentId);
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "${schema}"."Event" DISABLE TRIGGER "event_append_only"`,
    );
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "${schema}"."Event" SET payload = $1::jsonb WHERE "incidentId" = $2::uuid AND seq = 2`,
        JSON.stringify({ inviteId: randomUUID() }),
        incidentId,
      );
    } finally {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "${schema}"."Event" ENABLE TRIGGER "event_append_only"`,
      );
    }
    expect(await store.verifyChain(incidentId)).toEqual({ ok: false, brokenAtSeq: 2 });
  });

  it('rejects an invalid payload with a Zod error', async () => {
    const { incidentId, ownerId, now } = await createIncident(prisma);
    await expect(
      store.append(incidentId, 'message.sent', { kind: 'participant', id: ownerId }, now, {
        ...validMessage(incidentId, ownerId, now),
        body: 'x'.repeat(2001),
      }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('rejects message.sent after incident.ended', async () => {
    const { incidentId, ownerId, now } = await createIncident(prisma);
    await store.append(incidentId, 'incident.ended', { kind: 'system', id: 'system' }, now, {
      endedAt: now,
      closedBy: 'Operator',
    });
    await expect(
      store.append(
        incidentId,
        'message.sent',
        { kind: 'participant', id: ownerId },
        now,
        validMessage(incidentId, ownerId, now),
      ),
    ).rejects.toBeInstanceOf(EventRejected);
  });

  it('GET /health returns 200 with db ok', async () => {
    const config: Config = {
      DATABASE_URL: databaseUrl.toString(),
      PUBLIC_BASE_URL: 'http://localhost:5173',
      OPERATOR_PASSCODE: 'change-me',
      SIM_API_KEY: 'change-me',
      SESSION_SECRET: 'change-me',
      UPLOAD_DIR: './data/uploads',
      PORT: 3001,
      HOST: '0.0.0.0',
    };
    const built = await buildApp({ config, prisma, eventStore: store });
    app = built.app;
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ db: 'ok' });
  });
});

async function connectOrStartPostgres(admin: PrismaClient): Promise<void> {
  try {
    await admin.$queryRaw`SELECT 1`;
  } catch {
    await execFileAsync('docker', ['compose', 'up', '-d', '--wait'], { cwd: repoRoot });
    await admin.$queryRaw`SELECT 1`;
  }
}

async function createIncident(prisma: PrismaClient) {
  const now = Date.now();
  const incidentId = randomUUID();
  const ownerId = randomUUID();
  await prisma.incident.create({
    data: {
      id: incidentId,
      title: 'Integration',
      type: 'fire',
      status: 'active',
      createdAt: BigInt(now),
      ownerParticipantId: ownerId,
      lat: 52.2,
      lng: 0.12,
    },
  });
  return { incidentId, ownerId, now };
}

function appendInvite(store: EventStore, incidentId: string) {
  return store.append(incidentId, 'invite.revoked', { kind: 'system', id: 'system' }, Date.now(), {
    inviteId: randomUUID(),
  });
}

function validMessage(incidentId: string, ownerId: string, now: number) {
  return {
    id: randomUUID(),
    incidentId,
    from: ownerId,
    audience: { type: 'all' as const },
    priority: 'normal' as const,
    requiresAck: false,
    body: 'On scene',
    attachments: [],
    clientId: randomUUID(),
    createdAt: now,
  };
}
