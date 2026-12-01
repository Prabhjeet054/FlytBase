import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import type { EventStore } from './events/eventStore.js';
import { siteCollectionSchema } from './sites.js';

const config: Config = {
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/live_incident',
  PUBLIC_BASE_URL: 'http://localhost:5173',
  OPERATOR_PASSCODE: 'ops-passcode',
  SIM_API_KEY: 'simulator-key',
  SESSION_SECRET: 'session-signing-secret',
  UPLOAD_DIR: './data/uploads',
  PORT: 3001,
  HOST: '0.0.0.0',
};

const createdAt = BigInt(Date.now());
const incidentId = randomUUID();
const ownerParticipantId = randomUUID();
const incidentRow = {
  id: incidentId,
  title: 'Chemical storage fire',
  type: 'fire',
  status: 'active',
  createdAt,
  endedAt: null,
  ownerParticipantId,
  lat: 37.4,
  lng: -121.9,
  siteId: 'chemical-site',
};

const apps: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function createTestApp(queryRaw?: (...args: unknown[]) => Promise<unknown[]>) {
  const tx = {
    incident: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...incidentRow,
        ...data,
        endedAt: null,
      })),
    },
    invite: {
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
    },
    participant: { create: vi.fn(async () => ({})) },
    session: { create: vi.fn(async () => ({})) },
  };
  const prisma = {
    $queryRaw: vi.fn(queryRaw ?? (async () => [{ ok: 1 }])),
    $transaction: vi.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
    incident: {
      findMany: vi.fn(async () => [incidentRow]),
      findUnique: vi.fn(async () => incidentRow),
    },
    invite: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data) },
    session: {
      findFirst: vi.fn(async () => ({
        incidentId,
        participant: { id: ownerParticipantId, role: 'owner', leftAt: null },
      })),
    },
  } as unknown as PrismaClient;
  const append = vi.fn(async (incidentId: string, type: string) => {
    void incidentId;
    void type;
  });
  const built = buildApp({
    config,
    prisma,
    eventStore: { append } as unknown as EventStore,
  });
  return { built, prisma, tx, append };
}

async function login(app: Awaited<ReturnType<typeof buildApp>>['app']): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/ops/login',
    payload: { passcode: config.OPERATOR_PASSCODE },
  });
  const setCookie = response.headers['set-cookie'];
  if (typeof setCookie !== 'string') throw new Error('Expected the login response to set a cookie');
  return setCookie.split(';')[0];
}

describe('operator and site API', () => {
  it('sets a signed secure operator cookie and rejects an incorrect passcode', async () => {
    const { built } = createTestApp();
    const { app } = await built;
    apps.push(app);

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: 'incorrect' },
    });
    expect(rejected.statusCode).toBe(401);

    const accepted = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers['set-cookie']).toContain('ops_session=');
    expect(accepted.headers['set-cookie']).toContain('HttpOnly');
    expect(accepted.headers['set-cookie']).toContain('Secure');
    expect(accepted.headers['set-cookie']).toContain('SameSite=Lax');
    expect(accepted.headers['set-cookie']).toContain('Max-Age=43200');
  });

  it('generates radio codes using only the unambiguous alphabet', async () => {
    const { built } = createTestApp();
    const { app } = await built;
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/invites`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: {},
    });

    expect(response.statusCode).toBe(201);
    const { code } = response.json<{ code: string }>();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(code).not.toMatch(/[0O1I]/);
  });

  it('locks out the eleventh invalid join code from the same IP in a minute', async () => {
    let attempts = 0;
    const { built } = createTestApp(async () => {
      attempts += 1;
      return [
        {
          attempts,
          lockedUntil: attempts >= 11 ? BigInt(Date.now() + 60_000) : null,
        },
      ];
    });
    const { app } = await built;
    apps.push(app);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/join',
        remoteAddress: '192.0.2.45',
        payload: { code: 'AAAAAA', displayName: 'Unknown', role: 'field' },
      });
      expect(response.statusCode).toBe(404);
    }

    const lockedOut = await app.inject({
      method: 'POST',
      url: '/api/join',
      remoteAddress: '192.0.2.45',
      payload: { code: 'AAAAAA', displayName: 'Unknown', role: 'field' },
    });
    expect(lockedOut.statusCode).toBe(429);
  });

  it('creates an owner participant, session, and ordered incident events', async () => {
    const { built, tx, append } = createTestApp();
    const { app } = await built;
    apps.push(app);
    const cookie = await login(app);

    const response = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie },
      payload: {
        title: incidentRow.title,
        type: incidentRow.type,
        location: { lat: incidentRow.lat, lng: incidentRow.lng },
        siteId: incidentRow.siteId,
      },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      incident: {
        title: incidentRow.title,
        status: 'active',
        ownerParticipantId: expect.any(String),
        siteId: incidentRow.siteId,
      },
      ownerSessionToken: expect.any(String),
    });
    expect(tx.participant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          displayName: 'Operator',
          organization: 'Cockpit',
          role: 'owner',
        }),
      }),
    );
    expect(tx.session.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tokenHash: expect.any(String) }) }),
    );
    const createdIncidentId = response.json().incident.id;
    expect(append.mock.calls.map(([, type]) => type)).toEqual([
      'incident.created',
      'participant.joined',
    ]);
    expect(append.mock.calls.every(([id]) => id === createdIncidentId)).toBe(true);
  });

  it('protects operator incident routes and serves the labelled site GeoJSON', async () => {
    const { built } = createTestApp();
    const { app } = await built;
    apps.push(app);

    const unauthorized = await app.inject({ method: 'GET', url: '/api/ops/incidents' });
    expect(unauthorized.statusCode).toBe(401);
    const unauthorizedSites = await app.inject({ method: 'GET', url: '/api/sites' });
    expect(unauthorizedSites.statusCode).toBe(401);
    const cookie = await login(app);

    const site = await app.inject({
      method: 'GET',
      url: '/api/sites/chemical-site',
      headers: { cookie },
    });
    expect(site.statusCode).toBe(200);
    const siteData = siteCollectionSchema.parse(site.json());
    expect(siteData.type).toBe('FeatureCollection');
    expect(siteData.features).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ properties: expect.objectContaining({ label: 'Tank 3' }) }),
        expect.objectContaining({ properties: expect.objectContaining({ label: 'Building C' }) }),
      ]),
    );
    const sites = await app.inject({
      method: 'GET',
      url: '/api/sites',
      headers: { cookie },
    });
    expect(sites.json().sites).toHaveLength(3);
  });
});
