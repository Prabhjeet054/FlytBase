import { EventEmitter } from 'node:events';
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
const assignedParticipantId = '98d4523e-01b7-40b1-bc50-93f22b0ad068';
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

type TestSession = {
  id: string;
  incidentId: string;
  revokedAt: null;
  participant: { id: string; role: string; leftAt: bigint | null; displayName?: string };
  incident: typeof incidentRow;
};

const apps: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function createTestApp(
  queryRaw?: (...args: unknown[]) => Promise<unknown[]>,
  sessionRecord: TestSession | null = {
    id: 'session-id',
    incidentId,
    revokedAt: null,
    participant: {
      id: ownerParticipantId,
      role: 'owner',
      leftAt: null,
      displayName: 'Incident owner',
    },
    incident: incidentRow,
  },
) {
  const tx = {
    incident: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...incidentRow,
        ...data,
        endedAt: null,
      })),
      findUnique: vi.fn(async () => incidentRow),
    },
    invite: {
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    participant: { create: vi.fn(async () => ({})) },
    session: {
      create: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    handoverOffer: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
  };
  const targetParticipant = {
    id: assignedParticipantId,
    incidentId,
    displayName: 'Field responder',
    organization: 'Fire',
    role: 'field',
    team: null,
    joinedAt: BigInt(Date.now()),
    leftAt: null,
    deviceKind: 'phone',
    lastSeenAt: BigInt(Date.now()),
  };
  const prisma = {
    $queryRaw: vi.fn(queryRaw ?? (async () => [{ attempts: 1 }])),
    $transaction: vi.fn(
      async (transaction: ((transaction: typeof tx) => Promise<unknown>) | Promise<unknown>[]) =>
        typeof transaction === 'function' ? transaction(tx) : Promise.all(transaction),
    ),
    incident: {
      findMany: vi.fn(async () => [incidentRow]),
      findUnique: vi.fn(async () => incidentRow),
    },
    invite: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data) },
    participant: {
      findFirst: vi.fn(async () => targetParticipant),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...targetParticipant,
        ...data,
      })),
    },
    incidentTeam: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
    session: {
      findFirst: vi.fn(async () => sessionRecord),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  } as unknown as PrismaClient;
  const append = vi.fn(async () => undefined);
  const appendAnd = vi.fn(
    async (
      ...args: [
        string,
        string,
        unknown,
        number,
        unknown,
        ((transaction: typeof tx, event: unknown) => Promise<void>)?,
      ]
    ) => {
      const [, , , , , sideEffect] = args;
      if (sideEffect) await sideEffect(tx, {});
      await append(...args.slice(0, 5));
    },
  );
  const built = buildApp({
    config,
    prisma,
    eventStore: { append, appendAnd, emitter: new EventEmitter() } as unknown as EventStore,
  });
  return { built, prisma, tx, append, appendAnd };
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
  it('authenticates incident routes from bearer or cookie tokens and checks session scope', async () => {
    const { built, prisma } = createTestApp();
    const { app } = await built;
    apps.push(app);

    const bearer = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}`,
      headers: { authorization: 'Bearer owner-session-token' },
    });
    expect(bearer.statusCode).toBe(200);
    expect(prisma.session.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tokenHash: expect.any(String) }),
        include: { participant: true, incident: true },
      }),
    );

    const cookie = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}`,
      headers: { cookie: 'incident_session=owner-session-token' },
    });
    expect(cookie.statusCode).toBe(200);

    const crossIncident = await app.inject({
      method: 'GET',
      url: `/api/incidents/${randomUUID()}/state`,
      headers: { authorization: 'Bearer owner-session-token' },
    });
    expect(crossIncident.statusCode).toBe(403);
  });

  const invalidSessionCases: Array<{
    label: string;
    session: TestSession | null;
    statusCode: number;
  }> = [
    { label: 'revoked session', session: null, statusCode: 401 },
    {
      label: 'removed participant',
      session: {
        id: 'session-id',
        incidentId,
        revokedAt: null,
        participant: { id: ownerParticipantId, role: 'owner', leftAt: BigInt(Date.now()) },
        incident: incidentRow,
      },
      statusCode: 401,
    },
    {
      label: 'ended incident',
      session: {
        id: 'session-id',
        incidentId,
        revokedAt: null,
        participant: { id: ownerParticipantId, role: 'owner', leftAt: null },
        incident: { ...incidentRow, status: 'ended' },
      },
      statusCode: 410,
    },
  ];

  it.each(invalidSessionCases)('rejects a $label', async ({ session, statusCode }) => {
    const { built } = createTestApp(undefined, session);
    const { app } = await built;
    apps.push(app);
    const response = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}`,
      headers: { authorization: 'Bearer owner-session-token' },
    });
    expect(response.statusCode).toBe(statusCode);
  });

  it('limits owner-only actions to owners and commanders', async () => {
    const { built } = createTestApp(undefined, {
      id: 'session-id',
      incidentId,
      revokedAt: null,
      participant: { id: ownerParticipantId, role: 'field', leftAt: null },
      incident: incidentRow,
    });
    const { app } = await built;
    apps.push(app);

    const inviteList = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentId}/invites`,
      headers: { authorization: 'Bearer field-session-token' },
    });
    expect(inviteList.statusCode).toBe(403);
    const endIncident = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/end`,
      headers: { authorization: 'Bearer field-session-token' },
    });
    expect(endIncident.statusCode).toBe(403);
    const assignTeam = await app.inject({
      method: 'PATCH',
      url: `/api/incidents/${incidentId}/participants/${assignedParticipantId}/team`,
      headers: { authorization: 'Bearer field-session-token' },
      payload: { team: 'Engine 2' },
    });
    expect(assignTeam.statusCode).toBe(403);
    const assignRole = await app.inject({
      method: 'PATCH',
      url: `/api/incidents/${incidentId}/participants/${assignedParticipantId}/role`,
      headers: { authorization: 'Bearer field-session-token' },
      payload: { role: 'commander' },
    });
    expect(assignRole.statusCode).toBe(403);
  });

  it('allows an owner to end an incident and assign participant roles and teams', async () => {
    const { built, append, appendAnd, tx } = createTestApp();
    const { app } = await built;
    apps.push(app);

    const assignTeam = await app.inject({
      method: 'PATCH',
      url: `/api/incidents/${incidentId}/participants/${assignedParticipantId}/team`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: { team: 'Engine 2' },
    });
    expect(assignTeam.statusCode).toBe(200);
    expect(assignTeam.json()).toMatchObject({
      participant: { id: assignedParticipantId, team: 'Engine 2' },
    });

    const assignRole = await app.inject({
      method: 'PATCH',
      url: `/api/incidents/${incidentId}/participants/${assignedParticipantId}/role`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: { role: 'operator' },
    });
    expect(assignRole.statusCode).toBe(200);
    expect(assignRole.json()).toMatchObject({
      participant: { id: assignedParticipantId, role: 'operator' },
    });

    const createTeam = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/teams`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: { name: 'Crew 1 East' },
    });
    expect(createTeam.statusCode).toBe(201);
    expect(createTeam.json()).toMatchObject({
      team: { name: 'Crew 1 East', capacity: 4 },
    });

    const ended = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/end`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: { confirmation: 'END' },
    });
    expect(ended.statusCode).toBe(200);
    expect(ended.json()).toMatchObject({ incident: { id: incidentId, status: 'ended' } });
    expect(appendAnd).toHaveBeenCalledTimes(1);
    expect(tx.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { incidentId, revokedAt: null } }),
    );
    expect(tx.invite.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { incidentId, revokedAt: null } }),
    );
    expect(append).toHaveBeenLastCalledWith(
      incidentId,
      'incident.ended',
      { kind: 'participant', id: ownerParticipantId },
      expect.any(Number),
      { endedAt: expect.any(Number), closedBy: expect.any(String) },
    );
  });

  it('lets a participant leave and revokes their sessions', async () => {
    const fieldSession: TestSession = {
      id: 'session-id',
      incidentId,
      revokedAt: null,
      participant: { id: assignedParticipantId, role: 'field', leftAt: null },
      incident: incidentRow,
    };
    const { built, prisma, append } = createTestApp(undefined, fieldSession);
    const { app } = await built;
    apps.push(app);

    const response = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/leave`,
      headers: { authorization: 'Bearer field-session-token' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ left: true, leftAt: expect.any(Number) });
    expect(prisma.participant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: assignedParticipantId },
        data: expect.objectContaining({ presenceStatus: 'disconnected' }),
      }),
    );
    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          incidentId,
          participantId: assignedParticipantId,
          revokedAt: null,
        },
        data: { revokedAt: expect.anything() },
      }),
    );
    expect(append).toHaveBeenCalledWith(
      incidentId,
      'participant.left',
      { kind: 'participant', id: assignedParticipantId },
      expect.any(Number),
      { participantId: assignedParticipantId, leftAt: expect.any(Number) },
    );
  });

  it('limits authenticated incident writes to 30 per session per minute', async () => {
    let attempts = 0;
    const { built, append } = createTestApp(async () => [{ attempts: ++attempts }]);
    const { app } = await built;
    apps.push(app);

    for (let index = 0; index < 30; index += 1) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/incidents/${incidentId}/join-metric`,
        headers: { authorization: 'Bearer owner-session-token' },
        payload: { joinMs: 1000 },
      });
      expect(response.statusCode).toBe(200);
    }

    const limited = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/join-metric`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: { joinMs: 1000 },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(append).toHaveBeenCalledTimes(30);
  });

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

  it('does not end an incident if ownership changes after authorization', async () => {
    const { built, tx, append } = createTestApp();
    const { app } = await built;
    apps.push(app);
    tx.incident.findUnique.mockResolvedValue({
      ...incidentRow,
      ownerParticipantId: assignedParticipantId,
    });

    const response = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentId}/end`,
      headers: { authorization: 'Bearer owner-session-token' },
      payload: { confirmation: 'END' },
    });

    expect(response.statusCode).toBe(403);
    expect(append).not.toHaveBeenCalled();
    expect(tx.session.updateMany).not.toHaveBeenCalled();
    expect(tx.invite.updateMany).not.toHaveBeenCalled();
  });
});
