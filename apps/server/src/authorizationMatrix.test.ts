import { registerVoiceRoutes } from './media/voiceNotes.js';
import { registerPhotoRoutes } from './media/photoUploads.js';
import { registerAnnotationRoutes } from './annotations/annotationRoutes.js';
import type { IncidentProjectionManager } from './realtime/projections.js';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import Fastify, { type HTTPMethods } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerApiRoutes } from './apiRoutes.js';
import type { Config } from './config.js';
import type { EventStore } from './events/eventStore.js';
import { signMediaUrl } from './auth/mediaSignature.js';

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

const incidentAId = '8205bd02-634e-41de-bfc4-5a4ec8ea6a40';
const incidentBId = '6f800c52-5852-4c65-99a2-1c0861e23a4c';
const ownerParticipantId = '35c8b329-995d-4094-bbda-ddc46d41ac34';
const fieldParticipantId = '61a7043e-f4b4-4bd0-8d83-efc4a5fa1437';
const sessionAId = '98d4523e-01b7-40b1-bc50-93f22b0ad068';
const sessionBId = 'edb8d8a4-4fd4-44df-aeb4-2e0987c947b3';
const fieldSessionId = '930e6f4a-af57-4efb-9519-77127388bcef';
const sessionAToken = 'matrix-incident-a-session';
const sessionBToken = 'matrix-incident-b-session';
const fieldToken = 'matrix-field-session';
const mediaId = 'c0ba13b0-d954-4453-9c65-9ab606159493';

type RouteMethod = HTTPMethods;
type RegisteredRoute = { method: RouteMethod | RouteMethod[]; url: string };
type RouteContract = { method: RouteMethod; url: string; ownerOnly?: boolean };

const routeContracts: RouteContract[] = [
  { method: 'GET', url: '/api/incidents/:id/invites', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/invites', ownerOnly: true },
  { method: 'DELETE', url: '/api/incidents/:id/invites/:inviteId', ownerOnly: true },
  { method: 'GET', url: '/api/incidents/:id/media/:mediaId/url' },
  { method: 'POST', url: '/api/incidents/:id/end', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/handovers', ownerOnly: true },
  { method: 'GET', url: '/api/incidents/:id/handovers/pending' },
  { method: 'POST', url: '/api/incidents/:id/handovers/:handoverId/accept' },
  { method: 'POST', url: '/api/incidents/:id/teams', ownerOnly: true },
  { method: 'PATCH', url: '/api/incidents/:id/participants/:participantId/team', ownerOnly: true },
  { method: 'PATCH', url: '/api/incidents/:id/participants/:participantId/role', ownerOnly: true },
  { method: 'DELETE', url: '/api/incidents/:id/participants/:participantId', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/leave' },
  { method: 'GET', url: '/api/incidents/:id/media/:mediaId' },
  { method: 'GET', url: '/api/incidents/:id' },
  { method: 'GET', url: '/api/incidents/:id/state' },
  { method: 'GET', url: '/api/incidents/:id/drones' },
  { method: 'GET', url: '/api/incidents/:id/drones/available', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/drones/:droneId/attach', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/drones/:droneId/detach', ownerOnly: true },
  { method: 'GET', url: '/api/incidents/:id/events' },
  { method: 'GET', url: '/api/incidents/:id/drone-requests', ownerOnly: true },
  { method: 'GET', url: '/api/incidents/:id/realtime-stats', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/drones/stream/start', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/drones/stream/stop', ownerOnly: true },
  { method: 'POST', url: '/api/incidents/:id/join-metric' },
  { method: 'POST', url: '/api/incidents/:id/positions' },
  { method: 'POST', url: '/api/incidents/:id/annotations' },
  { method: 'DELETE', url: '/api/incidents/:id/annotations/:annotationId' },
  { method: 'POST', url: '/api/incidents/:id/wind', ownerOnly: true },
  { method: 'GET', url: '/api/incidents/:id/sectors/coverage' },
  { method: 'POST', url: '/api/incidents/:id/media/uploads' },
  { method: 'GET', url: '/api/incidents/:id/media/uploads/:uploadId' },
  { method: 'PUT', url: '/api/incidents/:id/media/uploads/:uploadId/:part' },
  { method: 'POST', url: '/api/incidents/:id/media/uploads/:uploadId/:part/complete' },
  { method: 'POST', url: '/api/incidents/:id/media/:mediaId/important' },
  { method: 'POST', url: '/api/incidents/:id/media/voice' },
  { method: 'POST', url: '/api/incidents/:id/snapshots' },
  { method: 'GET', url: '/api/incidents/:id/sites/:siteId' },
];

const incidentA = {
  id: incidentAId,
  title: 'Incident A',
  type: 'fire',
  status: 'active',
  createdAt: BigInt(Date.now()),
  endedAt: null,
  ownerParticipantId,
  lat: 1,
  lng: 2,
  siteId: null,
};
const incidentB = { ...incidentA, id: incidentBId, title: 'Incident B' };

function session(
  id: string,
  incident: typeof incidentA,
  participantId: string,
  role: 'owner' | 'field',
) {
  return {
    id,
    incidentId: incident.id,
    revokedAt: null,
    participant: { id: participantId, role, leftAt: null },
    incident,
  };
}

function urlFor(template: string, incidentId: string): string {
  const params: Record<string, string> = {
    id: incidentId,
    inviteId: '79b2a805-e1df-4bc8-b9f0-978cc7633a9d',
    mediaId,
    handoverId: 'aa5ac055-3573-4f90-b2d7-8fd90f0537b1',
    participantId: fieldParticipantId,
    droneId: '33333333-3333-4333-8333-333333333301',
    siteId: 'chemical-site',
    annotationId: '5f0d1c2e-7a3b-4c8d-9e1f-2a3b4c5d6e7f',
    uploadId: '6a1e2d3f-8b4c-4d9e-8f20-3b4c5d6e7f80',
    part: 'thumb',
  };
  return template.replace(/:([A-Za-z]+)/g, (_match, key: string) => {
    const value = params[key];
    if (!value) throw new Error(`Missing test value for route parameter :${key}`);
    return value;
  });
}

function routeKey(method: RouteMethod, url: string): string {
  return `${method.toUpperCase()} ${url}`;
}

function expectedRouteKeys(): string[] {
  return routeContracts.flatMap(({ method, url }) => {
    const methods = method === 'GET' ? ['GET', 'HEAD'] : [method];
    return methods.map((routeMethod) => routeKey(routeMethod as RouteMethod, url));
  });
}

function createAuthorizationApp() {
  const sessions = new Map([
    [
      createHash('sha256').update(sessionAToken).digest('hex'),
      session(sessionAId, incidentA, ownerParticipantId, 'owner'),
    ],
    [
      createHash('sha256').update(sessionBToken).digest('hex'),
      session(sessionBId, incidentB, 'ad31279c-ff06-4ad9-9031-d9fa6f52c26a', 'owner'),
    ],
    [
      createHash('sha256').update(fieldToken).digest('hex'),
      session(fieldSessionId, incidentA, fieldParticipantId, 'field'),
    ],
  ]);
  const sessionFindFirst = vi.fn(
    async ({ where }: { where: { tokenHash: string } }) => sessions.get(where.tokenHash) ?? null,
  );
  const droneFindMany = vi.fn(async () => [
    { id: 'bca7f575-3e89-45e8-a881-2a7eaee7583d', name: 'Unattached simulator drone' },
  ]);
  const prisma = {
    $queryRaw: vi.fn(async () => [{ attempts: 1 }]),
    session: { findFirst: sessionFindFirst },
    incident: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    participant: { findMany: vi.fn(async () => []) },
    event: { findMany: vi.fn(async () => []) },
    drone: { findMany: droneFindMany },
    incidentTeam: { findMany: vi.fn(async () => []) },
  } as unknown as PrismaClient;
  const app = Fastify({ logger: false });
  app.decorateRequest('incidentSession', null);

  const registeredRoutes: RegisteredRoute[] = [];
  app.addHook('onRoute', (route) => {
    registeredRoutes.push({
      method: route.method,
      url: route.url,
    });
  });
  const eventStore = {
    append: vi.fn(async () => ({ seq: 1 })),
    emitter: new EventEmitter(),
  } as unknown as EventStore;
  registerApiRoutes(app, config, prisma, eventStore);
  const projections = {
    getOrLoad: vi.fn(async () => ({ annotations: {}, media: {} })),
  } as unknown as IncidentProjectionManager;
  registerAnnotationRoutes(app, prisma, eventStore, projections);
  registerPhotoRoutes(app, prisma, eventStore, projections, config.UPLOAD_DIR);
  registerVoiceRoutes(app, prisma, config.UPLOAD_DIR);

  return { app, prisma, registeredRoutes, sessionFindFirst, droneFindMany, eventStore };
}

describe('incident authorization matrix', () => {
  const built = createAuthorizationApp();

  beforeAll(async () => {
    await built.app.ready();
  });

  afterAll(async () => {
    await built.app.close();
  });

  const incidentRoutes = () =>
    built.registeredRoutes
      .filter(({ url }) => url.startsWith('/api/incidents/'))
      .flatMap(({ method, url }) =>
        (Array.isArray(method) ? method : [method]).map((routeMethod) => ({
          method: routeMethod,
          url,
          key: routeKey(routeMethod, url),
        })),
      )
      .sort((left, right) => left.key.localeCompare(right.key));

  it('keeps the matrix in sync with every registered incident route', () => {
    expect(incidentRoutes().map(({ key }) => key)).toEqual(expectedRouteKeys().sort());
  });

  it('requires a session on every registered /api/incidents/* method', async () => {
    for (const route of incidentRoutes()) {
      const response = await built.app.inject({
        method: route.method,
        url: urlFor(route.url, incidentAId),
      });
      expect(response.statusCode, route.key).toBe(401);
    }
  });

  it('rejects incident A sessions against incident B on every registered method', async () => {
    for (const route of incidentRoutes()) {
      const response = await built.app.inject({
        method: route.method,
        url: urlFor(route.url, incidentBId),
        headers: { authorization: `Bearer ${sessionAToken}` },
      });
      expect(response.statusCode, route.key).toBe(403);
    }
  });

  it('refuses no-go zones from field participants with 403 and accepts them from the owner', async () => {
    const zone = {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry — collapse risk',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-121.9, 37.4],
            [-121.9, 37.401],
            [-121.899, 37.401],
            [-121.9, 37.4],
          ],
        ],
      },
    };
    const field = await built.app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentAId}/annotations`,
      headers: { authorization: `Bearer ${fieldToken}` },
      payload: zone,
    });
    expect(field.statusCode).toBe(403);
    expect(field.json().message).toMatch(/owners and commanders/);

    const owner = await built.app.inject({
      method: 'POST',
      url: `/api/incidents/${incidentAId}/annotations`,
      headers: { authorization: `Bearer ${sessionAToken}` },
      payload: zone,
    });
    expect(owner.statusCode).toBe(201);
    expect(owner.json().annotation).toMatchObject({ callsign: 'Z-1', version: 1 });
  });

  it('rejects field participants on every owner-only route', async () => {
    const ownerOnlyRoutes = incidentRoutes().filter((route) =>
      routeContracts.some(
        (contract) =>
          contract.ownerOnly && route.method === contract.method && route.url === contract.url,
      ),
    );
    expect(ownerOnlyRoutes).toHaveLength(
      routeContracts.filter(({ ownerOnly }) => ownerOnly).length,
    );

    for (const route of ownerOnlyRoutes) {
      const response = await built.app.inject({
        method: route.method,
        url: urlFor(route.url, incidentAId),
        headers: { authorization: `Bearer ${fieldToken}` },
      });
      expect(response.statusCode, route.key).toBe(403);
    }
  });

  it('rejects cross-incident and expired signed media requests', async () => {
    const incidentBSession = await built.app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentAId}/media/${mediaId}`,
      headers: { authorization: `Bearer ${sessionBToken}` },
    });
    expect(incidentBSession.statusCode).toBe(403);

    const expiredAt = Date.now() - 1;
    const expiredSignature = signMediaUrl(
      config.SESSION_SECRET,
      incidentAId,
      mediaId,
      sessionAId,
      'original',
      expiredAt,
    );
    const expired = await built.app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentAId}/media/${mediaId}?session=${sessionAId}&variant=original&expires=${expiredAt}&signature=${expiredSignature}`,
    });
    expect(expired.statusCode).toBe(401);
  });

  it('does not expose unattached simulator drones in incident state', async () => {
    const response = await built.app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentAId}/state`,
      headers: { authorization: `Bearer ${sessionAToken}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('bca7f575-3e89-45e8-a881-2a7eaee7583d');
    expect(response.json()).not.toHaveProperty('drones');
    expect(built.droneFindMany).not.toHaveBeenCalled();
  });
});
