import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { incidentTypeSchema, latLngSchema } from '@lir/shared';
import { z } from 'zod';
import { checkOperatorPasscode } from './auth/operatorPasscode.js';
import {
  OPS_SESSION_COOKIE,
  OPS_SESSION_TTL_SECONDS,
  signOperatorSession,
  verifyOperatorSession,
} from './auth/opsSession.js';
import type { Config } from './config.js';
import type { EventStore } from './events/eventStore.js';
import { getSite, listSites } from './sites.js';

const loginBodySchema = z.object({ passcode: z.string().min(1).max(256) });
const createIncidentBodySchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    type: incidentTypeSchema,
    location: latLngSchema,
    siteId: z.string().min(1).optional(),
  })
  .strict();

type IncidentRow = {
  id: string;
  title: string;
  type: string;
  status: string;
  createdAt: bigint;
  endedAt: bigint | null;
  ownerParticipantId: string;
  lat: number;
  lng: number;
  siteId: string | null;
};

function toIncident(row: IncidentRow) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    status: row.status,
    createdAt: Number(row.createdAt),
    ...(row.endedAt === null ? {} : { endedAt: Number(row.endedAt) }),
    ownerParticipantId: row.ownerParticipantId,
    location: { lat: row.lat, lng: row.lng },
    ...(row.siteId === null ? {} : { siteId: row.siteId }),
  };
}

function sessionFromRequest(request: FastifyRequest, config: Config) {
  const cookie = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${OPS_SESSION_COOKIE}=`))
    ?.slice(OPS_SESSION_COOKIE.length + 1);
  return verifyOperatorSession(config.SESSION_SECRET, cookie);
}

function requireOperator(request: FastifyRequest, reply: FastifyReply, config: Config) {
  const session = sessionFromRequest(request, config);
  if (!session) {
    reply.code(401).send({ message: 'Operator authentication required.' });
    return null;
  }
  return session;
}

export function registerApiRoutes(
  app: FastifyInstance,
  config: Config,
  prisma: PrismaClient,
  eventStore: EventStore,
): void {
  app.post('/api/ops/login', async (request, reply) => {
    const parsed = loginBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: 'Enter a valid operator passcode.' });
    }
    if (!checkOperatorPasscode(parsed.data.passcode, config.OPERATOR_PASSCODE)) {
      return reply.code(401).send({ message: 'Operator passcode was not accepted.' });
    }

    const displayName = config.OPERATOR_DISPLAY_NAME ?? 'Operator';
    const token = signOperatorSession(config.SESSION_SECRET, displayName);
    reply.header(
      'set-cookie',
      `${OPS_SESSION_COOKIE}=${token}; Path=/; Max-Age=${OPS_SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
    );
    reply.header('cache-control', 'no-store');
    return { operator: { displayName } };
  });

  app.get('/api/ops/session', async (request, reply) => {
    const session = requireOperator(request, reply, config);
    return session ? { operator: { displayName: session.displayName } } : reply;
  });

  app.get('/api/ops/incidents', async (request, reply) => {
    const operator = requireOperator(request, reply, config);
    if (!operator) return reply;
    const incidents = await prisma.incident.findMany({
      orderBy: { createdAt: 'desc' },
    });
    incidents.sort((left, right) => {
      if (left.status !== right.status) return left.status === 'active' ? -1 : 1;
      return Number(right.createdAt - left.createdAt);
    });
    return {
      incidents: incidents.map((incident) => toIncident(incident)),
      operator: { displayName: operator.displayName },
      serverTime: Date.now(),
    };
  });

  app.post('/api/ops/incidents', async (request, reply) => {
    const operator = requireOperator(request, reply, config);
    if (!operator) return reply;

    const parsed = createIncidentBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ message: 'Provide a title, incident type, and valid location.' });
    }
    const input = parsed.data;
    if (input.siteId && !getSite(input.siteId)) {
      return reply.code(400).send({ message: 'The selected site does not exist.' });
    }

    const now = Date.now();
    const incidentId = randomUUID();
    const ownerParticipantId = randomUUID();
    const ownerSessionToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(ownerSessionToken).digest('hex');
    const incident = await prisma.$transaction(async (tx) => {
      const created = await tx.incident.create({
        data: {
          id: incidentId,
          title: input.title,
          type: input.type,
          status: 'active',
          createdAt: BigInt(now),
          ownerParticipantId,
          lat: input.location.lat,
          lng: input.location.lng,
          siteId: input.siteId ?? null,
        },
      });
      await tx.participant.create({
        data: {
          id: ownerParticipantId,
          incidentId,
          displayName: operator.displayName,
          organization: 'Cockpit',
          role: 'owner',
          joinedAt: BigInt(now),
          deviceKind: 'desktop',
          lastSeenAt: BigInt(now),
        },
      });
      await tx.session.create({
        data: {
          id: randomUUID(),
          incidentId,
          participantId: ownerParticipantId,
          tokenHash,
          createdAt: BigInt(now),
        },
      });
      return created;
    });

    const incidentView = toIncident(incident);
    const actor = { kind: 'participant' as const, id: ownerParticipantId };
    await eventStore.append(incidentId, 'incident.created', actor, now, incidentView);
    await eventStore.append(incidentId, 'participant.joined', actor, now, {
      id: ownerParticipantId,
      incidentId,
      displayName: operator.displayName,
      organization: 'Cockpit',
      role: 'owner',
      joinedAt: now,
      lastSeenAt: now,
      deviceKind: 'desktop',
    });

    return reply.code(201).send({
      incident: incidentView,
      ownerSessionToken,
      serverTime: Date.now(),
    });
  });

  app.get<{ Params: { id: string } }>('/api/ops/incidents/:id', async (request, reply) => {
    if (!requireOperator(request, reply, config)) return reply;
    const { id } = request.params;
    const incident = await findIncident(prisma, id);
    if (!incident) return reply.code(404).send({ message: 'Incident not found.' });
    return { incident: toIncident(incident), serverTime: Date.now() };
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id', async (request, reply) => {
    const { id } = request.params;
    const incident = await findIncident(prisma, id);
    if (!incident) return reply.code(404).send({ message: 'Incident not found.' });
    return { incident: toIncident(incident), serverTime: Date.now() };
  });

  app.get('/api/sites', async () => ({ sites: listSites() }));

  app.get<{ Params: { id: string } }>('/api/sites/:id', async (request, reply) => {
    const { id } = request.params;
    const site = getSite(id);
    if (!site) return reply.code(404).send({ message: 'Site not found.' });
    return reply.type('application/geo+json').send(site);
  });
}

async function findIncident(prisma: PrismaClient, id: string): Promise<IncidentRow | null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  return prisma.incident.findUnique({ where: { id } });
}
