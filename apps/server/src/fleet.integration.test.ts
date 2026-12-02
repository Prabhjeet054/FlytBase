import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DroneSimulatorService } from '../../simulator/src/csiClient.js';
import { DRONE_PROFILES } from '../../simulator/src/profiles.js';
import { RealtimeClient, realtimeStore } from '../../web/src/realtime/index.js';
import { buildApp, type BuiltApp } from './app.js';
import type { Config } from './config.js';
import { EventStore } from './events/eventStore.js';

const execFileAsync = promisify(execFile);
const serverRoot = fileURLToPath(new URL('..', import.meta.url));
const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident';

function baseDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? readEnvUrl() ?? LOCAL_DATABASE_URL;
  const url = new URL(raw);
  url.searchParams.delete('schema');
  url.searchParams.delete('connection_limit');
  url.searchParams.delete('pool_timeout');
  return url.toString();
}

function readEnvUrl(): string | undefined {
  try {
    const envFile = readFileSync(new URL('../../../.env', import.meta.url), 'utf8');
    const line = envFile.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
    return line?.slice('DATABASE_URL='.length).trim() || undefined;
  } catch {
    return undefined;
  }
}

describe('simulator fleet on the incident workspace', () => {
  const schema = `fleet_${randomUUID().replace(/-/g, '')}`;
  const databaseUrl = new URL(baseDatabaseUrl());
  databaseUrl.searchParams.set('schema', schema);

  let admin: PrismaClient | undefined;
  let prisma: PrismaClient;
  let built: BuiltApp;
  let baseUrl = '';
  let simulator: DroneSimulatorService | undefined;
  let client: RealtimeClient | undefined;

  beforeAll(async () => {
    const adminUrl = new URL(baseDatabaseUrl());
    adminUrl.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await execFileAsync(
      fileURLToPath(new URL('../node_modules/.bin/prisma', import.meta.url)),
      ['migrate', 'deploy'],
      {
        cwd: serverRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
      },
    );
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl.toString() } } });
    const config: Config = {
      DATABASE_URL: databaseUrl.toString(),
      PUBLIC_BASE_URL: 'http://localhost:5173',
      OPERATOR_PASSCODE: 'fleet-passcode',
      SIM_API_KEY: 'fleet-sim-key',
      SESSION_SECRET: 'fleet-session-secret',
      UPLOAD_DIR: './data/uploads',
      PORT: 0,
      HOST: '127.0.0.1',
    };
    built = await buildApp({ config, prisma, eventStore: new EventStore(prisma) });
    baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
  }, 60_000);

  afterAll(async () => {
    client?.disconnect();
    await simulator?.close();
    await built?.app.close();
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
    realtimeStore.getState().reset(null);
  });

  it('shows three attached drones with different telemetry fields within 3 s', async () => {
    simulator = new DroneSimulatorService({
      csiUrl: `${baseUrl.replace(/^http/, 'ws')}/csi`,
      simApiKey: 'fleet-sim-key',
      telemetryHz: 5,
      videoHz: 0,
      autoConnect: true,
      autoStartTimers: true,
    });

    const { incidentId, ownerToken } = await seedIncident(prisma);
    await waitForSimulator(built, incidentId, ownerToken);

    realtimeStore.getState().reset(incidentId);
    client = new RealtimeClient({
      incidentId,
      sessionToken: ownerToken,
      url: baseUrl,
      store: realtimeStore,
    });
    await client.connect();
    const connectedAt = Date.now() + 5_000;
    while (realtimeStore.getState().connectionState !== 'connected' && Date.now() < connectedAt) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(realtimeStore.getState().connectionState).toBe('connected');

    const attachedAt = Date.now();
    for (const profile of DRONE_PROFILES) {
      const response = await built.app.inject({
        method: 'POST',
        url: `/api/incidents/${incidentId}/drones/${profile.droneId}/attach`,
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(response.statusCode).toBe(200);
    }

    installDom();
    const { renderFleet, fieldLists } = await import('../../web/src/test/renderFleet.js');
    const view = renderFleet(
      incidentId,
      ownerToken,
      DRONE_PROFILES.map((profile) => ({
        id: profile.droneId,
        name: profile.name,
        model: profile.model,
        source: 'sim',
        capabilities: [...profile.capabilities],
        status: 'connected',
        lastTelemetryAt: Date.now(),
        attachedAt,
      })),
    );

    const expected = DRONE_PROFILES.map((profile) =>
      [...profile.fieldKeys].sort().join('|'),
    ).sort();
    const deadline = attachedAt + 3_000;
    let lists: string[][] = [];
    while (Date.now() < deadline) {
      lists = fieldLists(view.container);
      if (
        lists.length === 3 &&
        new Set(lists.map((keys) => keys.join('|'))).size === 3 &&
        lists
          .map((keys) => keys.join('|'))
          .sort()
          .join('\n') === expected.join('\n')
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    expect(Date.now() - attachedAt).toBeLessThan(3_000);
    expect(lists.map((keys) => keys.join('|')).sort()).toEqual(expected);
    view.unmount();
  }, 20_000);
});

function installDom(): void {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost:5173/',
    pretendToBeVisual: true,
  });
  const host = globalThis as typeof globalThis & Record<string, unknown>;
  host.window = dom.window;
  host.document = dom.window.document;
  Object.defineProperty(host, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  });
  host.HTMLElement = dom.window.HTMLElement;
  host.SVGElement = dom.window.SVGElement;
  host.Element = dom.window.Element;
  host.Node = dom.window.Node;
  host.DocumentFragment = dom.window.DocumentFragment;
  host.MutationObserver = dom.window.MutationObserver;
  host.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  host.IS_REACT_ACT_ENVIRONMENT = true;
}

async function waitForSimulator(built: BuiltApp, incidentId: string, ownerToken: string) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const response = await built.app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}/drones/available`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    if (response.statusCode === 200) {
      const body = response.json<{ drones: Array<{ id: string }> }>();
      const ids = new Set(body.drones.map((drone) => drone.id));
      if (DRONE_PROFILES.every((profile) => ids.has(profile.droneId))) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Simulator drones did not register');
}

async function seedIncident(prisma: PrismaClient) {
  const now = Date.now();
  const incidentId = randomUUID();
  const ownerId = randomUUID();
  const ownerToken = randomBytes(24).toString('base64url');
  await prisma.incident.create({
    data: {
      id: incidentId,
      title: 'Fleet',
      type: 'fire',
      status: 'active',
      createdAt: BigInt(now),
      ownerParticipantId: ownerId,
      lat: 37.4,
      lng: -121.9,
    },
  });
  await prisma.participant.create({
    data: {
      id: ownerId,
      incidentId,
      displayName: 'Owner',
      organization: 'Fire',
      role: 'owner',
      joinedAt: BigInt(now),
      deviceKind: 'desktop',
      lastSeenAt: BigInt(now),
    },
  });
  await prisma.session.create({
    data: {
      id: randomUUID(),
      incidentId,
      participantId: ownerId,
      tokenHash: createHash('sha256').update(ownerToken).digest('hex'),
      createdAt: BigInt(now),
    },
  });
  const eventStore = new EventStore(prisma);
  await eventStore.append(
    incidentId,
    'incident.created',
    { kind: 'participant', id: ownerId },
    now,
    {
      id: incidentId,
      title: 'Fleet',
      type: 'fire',
      status: 'active',
      createdAt: now,
      ownerParticipantId: ownerId,
      location: { lat: 37.4, lng: -121.9 },
    },
  );
  await eventStore.append(
    incidentId,
    'participant.joined',
    { kind: 'participant', id: ownerId },
    now,
    {
      id: ownerId,
      incidentId,
      displayName: 'Owner',
      organization: 'Fire',
      role: 'owner',
      joinedAt: now,
      lastSeenAt: now,
      deviceKind: 'desktop',
    },
  );
  return { incidentId, ownerToken };
}
