import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { deviceKindSchema, incidentTypeSchema, latLngSchema } from '@lir/shared';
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
import { recordPosition } from './positions/recordPosition.js';
import { getSite, listSites } from './sites.js';

const loginBodySchema = z.object({ passcode: z.string().min(1).max(256) });
const incidentSessionCookie = 'incident_session';
const createIncidentBodySchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    type: incidentTypeSchema,
    location: latLngSchema,
    siteId: z.string().min(1).optional(),
  })
  .strict();
const inviteRoleSchema = z.enum(['commander', 'field', 'remote', 'observer']);
const createInviteBodySchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    expiresInMin: z.number().int().min(1).max(525_600).optional(),
    maxUses: z.number().int().min(1).max(2_147_483_647).optional(),
    defaultRole: inviteRoleSchema.default('field'),
  })
  .strict();
const inviteTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const inviteCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-HJ-NP-Z2-9]{6}$/i);
const joinPreviewBodySchema = z
  .object({
    token: inviteTokenSchema.optional(),
    code: inviteCodeSchema.optional(),
  })
  .strict()
  .refine((input) => Boolean(input.token) !== Boolean(input.code));
const joinBodySchema = z
  .object({
    token: inviteTokenSchema.optional(),
    code: inviteCodeSchema.optional(),
    displayName: z.string().trim().min(1).max(80),
    organization: z.string().trim().min(1).max(100).optional(),
    role: z.enum(['field', 'remote']),
    team: z.string().trim().min(1).max(80).optional(),
    deviceKind: deviceKindSchema.default('phone'),
  })
  .strict()
  .refine((input) => Boolean(input.token) !== Boolean(input.code));
const positionBodySchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().nonnegative().optional(),
    capturedAt: z.number().int().nonnegative().optional(),
    source: z.enum(['gps', 'manual']),
  })
  .strict();
const joinMetricBodySchema = z.object({ joinMs: z.number().int().min(0).max(3_600_000) }).strict();

const JOIN_CODE_LIMIT = 10;
const JOIN_CODE_WINDOW_MS = 60_000;
const JOIN_CODE_LOCKOUT_MS = 15 * 60_000;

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

async function findSession(request: FastifyRequest, prisma: PrismaClient) {
  const authorization = request.headers.authorization;
  const bearerToken =
    typeof authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization)?.[1] : null;
  const cookieToken = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${incidentSessionCookie}=`))
    ?.slice(incidentSessionCookie.length + 1);
  const token = bearerToken ?? cookieToken;
  if (!token) return null;
  return prisma.session.findFirst({
    where: {
      tokenHash: createHash('sha256').update(token).digest('hex'),
      revokedAt: null,
    },
    include: { participant: true },
  });
}

function presentedSessionToken(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  const bearerToken =
    typeof authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization)?.[1] : null;
  if (bearerToken) return bearerToken;
  return (
    request.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${incidentSessionCookie}=`))
      ?.slice(incidentSessionCookie.length + 1) ?? null
  );
}

async function findAuthenticatedParticipant(
  request: FastifyRequest,
  prisma: PrismaClient,
  incidentId: string,
) {
  const session = await findSession(request, prisma);
  if (!session || session.incidentId !== incidentId || session.participant.leftAt !== null) {
    return null;
  }
  return session.participant;
}

async function requireIncidentSession(
  request: FastifyRequest,
  reply: FastifyReply,
  prisma: PrismaClient,
  incidentId: string,
) {
  const session = await findSession(request, prisma);
  if (!session || session.participant.leftAt !== null) {
    reply.code(401).send({ message: 'Incident participant authentication required.' });
    return null;
  }
  if (session.incidentId !== incidentId) {
    reply.code(403).send({ message: 'This session cannot access another incident.' });
    return null;
  }
  return session;
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function setIncidentSessionCookies(reply: FastifyReply, incidentId: string, token: string) {
  const cookie = (path: string) =>
    `${incidentSessionCookie}=${token}; Path=${path}; HttpOnly; Secure; SameSite=Lax`;
  reply.header('set-cookie', [cookie(`/i/${incidentId}`), cookie(`/api/incidents/${incidentId}`)]);
}

async function requireInviteManager(
  request: FastifyRequest,
  reply: FastifyReply,
  prisma: PrismaClient,
  incidentId: string,
) {
  const participant = await findAuthenticatedParticipant(request, prisma, incidentId);
  if (!participant) {
    reply.code(401).send({ message: 'Incident participant authentication required.' });
    return null;
  }
  if (participant.role !== 'owner' && participant.role !== 'commander') {
    reply.code(403).send({ message: 'Only incident owners and commanders can manage invites.' });
    return null;
  }
  return participant;
}

async function recordJoinCodeAttempt(prisma: PrismaClient, ipHash: string, now: number) {
  const nowMs = BigInt(now);
  const windowStart = BigInt(now - JOIN_CODE_WINDOW_MS);
  const lockoutUntil = BigInt(now + JOIN_CODE_LOCKOUT_MS);
  const rows = await prisma.$queryRaw<Array<{ attempts: number; lockedUntil: bigint | null }>>`
    INSERT INTO "JoinCodeRateLimit" ("ipHash", "windowStartedAt", "attempts", "lockedUntil")
    VALUES (${ipHash}, ${nowMs}, 1, NULL)
    ON CONFLICT ("ipHash") DO UPDATE SET
      "windowStartedAt" = CASE
        WHEN "JoinCodeRateLimit"."lockedUntil" > ${nowMs}
          THEN "JoinCodeRateLimit"."windowStartedAt"
        WHEN "JoinCodeRateLimit"."windowStartedAt" <= ${windowStart}
          THEN ${nowMs}
        ELSE "JoinCodeRateLimit"."windowStartedAt"
      END,
      "attempts" = CASE
        WHEN "JoinCodeRateLimit"."lockedUntil" > ${nowMs}
          THEN "JoinCodeRateLimit"."attempts"
        WHEN "JoinCodeRateLimit"."windowStartedAt" <= ${windowStart}
          THEN 1
        ELSE "JoinCodeRateLimit"."attempts" + 1
      END,
      "lockedUntil" = CASE
        WHEN "JoinCodeRateLimit"."lockedUntil" > ${nowMs}
          THEN "JoinCodeRateLimit"."lockedUntil"
        WHEN "JoinCodeRateLimit"."windowStartedAt" <= ${windowStart}
          THEN NULL
        WHEN "JoinCodeRateLimit"."attempts" >= ${JOIN_CODE_LIMIT}
          THEN ${lockoutUntil}
        ELSE NULL
      END
    RETURNING "attempts", "lockedUntil"
  `;
  return rows[0] ?? null;
}

function publicInvite(invite: {
  id: string;
  label: string;
  defaultRole: string;
  createdAt: bigint;
  expiresAt: bigint | null;
  revokedAt: bigint | null;
  maxUses: number | null;
  uses: number;
}) {
  return {
    id: invite.id,
    label: invite.label,
    defaultRole: invite.defaultRole,
    createdAt: Number(invite.createdAt),
    expiresAt: invite.expiresAt === null ? null : Number(invite.expiresAt),
    revokedAt: invite.revokedAt === null ? null : Number(invite.revokedAt),
    maxUses: invite.maxUses,
    uses: invite.uses,
  };
}

function hashJoinCode(secret: string, code: string): string {
  return createHmac('sha256', secret).update(code).digest('hex');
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

  app.get<{ Params: { id: string } }>('/api/incidents/:id/invites', async (request, reply) => {
    const { id } = request.params;
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ message: 'Incident not found.' });
    }
    if (!(await requireInviteManager(request, reply, prisma, id))) return reply;
    const invites = await prisma.invite.findMany({
      where: { incidentId: id },
      orderBy: { createdAt: 'desc' },
    });
    return { invites: invites.map(publicInvite), serverTime: Date.now() };
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/invites', async (request, reply) => {
    const { id } = request.params;
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ message: 'Incident not found.' });
    }
    const manager = await requireInviteManager(request, reply, prisma, id);
    if (!manager) return reply;
    const incident = await findIncident(prisma, id);
    if (!incident) return reply.code(404).send({ message: 'Incident not found.' });
    if (incident.status !== 'active') {
      return reply.code(409).send({ message: 'Invites cannot be created for an ended incident.' });
    }

    const parsed = createInviteBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ message: 'Provide valid invite settings.' });
    }
    const input = parsed.data;
    const token = randomBytes(32).toString('base64url');
    const code = Array.from(
      randomBytes(6),
      (byte) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[byte & 31],
    ).join('');
    const now = Date.now();
    const inviteId = randomUUID();
    const invite = await prisma.invite.create({
      data: {
        id: inviteId,
        incidentId: id,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        codeHash: hashJoinCode(config.SESSION_SECRET, code),
        label: input.label ?? 'Incident invite',
        defaultRole: input.defaultRole,
        createdBy: manager.id,
        createdAt: BigInt(now),
        expiresAt:
          input.expiresInMin === undefined ? null : BigInt(now + input.expiresInMin * 60_000),
        maxUses: input.maxUses ?? null,
      },
    });
    await eventStore.append(id, 'invite.created', { kind: 'participant', id: manager.id }, now, {
      inviteId,
      role: input.defaultRole,
      createdBy: manager.id,
    });

    return reply.code(201).send({
      invite: publicInvite(invite),
      url: new URL(`/j/${token}`, config.PUBLIC_BASE_URL).toString(),
      code,
      codeUrl: new URL('/code', config.PUBLIC_BASE_URL).toString(),
      serverTime: Date.now(),
    });
  });

  app.delete<{ Params: { id: string; inviteId: string } }>(
    '/api/incidents/:id/invites/:inviteId',
    async (request, reply) => {
      const { id, inviteId } = request.params;
      if (
        !z.string().uuid().safeParse(id).success ||
        !z.string().uuid().safeParse(inviteId).success
      ) {
        return reply.code(404).send({ message: 'Invite not found.' });
      }
      const manager = await requireInviteManager(request, reply, prisma, id);
      if (!manager) return reply;
      const existing = await prisma.invite.findFirst({ where: { id: inviteId, incidentId: id } });
      if (!existing) return reply.code(404).send({ message: 'Invite not found.' });
      if (existing.revokedAt !== null) return { revoked: true };

      const revokedAt = BigInt(Date.now());
      await prisma.invite.update({
        where: { id: inviteId },
        data: { revokedAt },
      });
      await eventStore.append(
        id,
        'invite.revoked',
        { kind: 'participant', id: manager.id },
        Number(revokedAt),
        { inviteId },
      );
      return { revoked: true };
    },
  );

  app.post('/api/join/preview', async (request, reply) => {
    const parsed = joinPreviewBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: 'Provide one valid invite link or code.' });
    }
    const input = parsed.data;
    let lookup: { tokenHash: string } | { codeHash: string };
    if (input.code) {
      const ipHash = createHmac('sha256', config.SESSION_SECRET).update(request.ip).digest('hex');
      const limit = await recordJoinCodeAttempt(prisma, ipHash, Date.now());
      if (!limit) throw new Error('Failed to record join code attempt.');
      if (limit.lockedUntil !== null) {
        const retryAfter = Math.max(1, Math.ceil((Number(limit.lockedUntil) - Date.now()) / 1000));
        reply.header('retry-after', retryAfter);
        return reply.code(429).send({ message: 'Too many code attempts. Try again later.' });
      }
      lookup = { codeHash: hashJoinCode(config.SESSION_SECRET, input.code.toUpperCase()) };
    } else {
      lookup = { tokenHash: createHash('sha256').update(input.token!).digest('hex') };
    }
    const invite = await prisma.invite.findUnique({ where: lookup });
    if (!invite) return reply.code(404).send({ message: 'This invite is invalid.' });
    const incident = await findIncident(prisma, invite.incidentId);
    if (!incident || incident.status !== 'active') {
      return reply.code(410).send({ message: 'This incident is no longer active.' });
    }
    const session = await findSession(request, prisma);
    const canRejoin = session?.incidentId === incident.id && session.participant.leftAt === null;
    if (
      !canRejoin &&
      (invite.revokedAt !== null ||
        (invite.expiresAt !== null && Number(invite.expiresAt) <= Date.now()) ||
        (invite.maxUses !== null && invite.uses >= invite.maxUses))
    ) {
      return reply.code(410).send({ message: 'This invite is no longer active.' });
    }
    const inviter = await prisma.participant.findUnique({
      where: { id: invite.createdBy },
      select: { organization: true },
    });
    return {
      incident: { id: incident.id, title: incident.title, type: incident.type },
      inviterOrganization: inviter?.organization ?? 'Incident operator',
    };
  });

  app.post('/api/join', async (request, reply) => {
    const parsed = joinBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ message: 'Provide an invite link or code and your name.' });
    }
    const input = parsed.data;
    let lookup: { tokenHash: string } | { codeHash: string };
    if (input.code) {
      const ipHash = createHmac('sha256', config.SESSION_SECRET).update(request.ip).digest('hex');
      const limit = await recordJoinCodeAttempt(prisma, ipHash, Date.now());
      if (!limit) throw new Error('Failed to record join code attempt.');
      if (limit.lockedUntil !== null) {
        const retryAfter = Math.max(1, Math.ceil((Number(limit.lockedUntil) - Date.now()) / 1000));
        reply.header('retry-after', retryAfter);
        return reply.code(429).send({ message: 'Too many code attempts. Try again later.' });
      }
      lookup = { codeHash: hashJoinCode(config.SESSION_SECRET, input.code.toUpperCase()) };
    } else {
      lookup = { tokenHash: createHash('sha256').update(input.token!).digest('hex') };
    }

    const priorToken = presentedSessionToken(request);
    const priorTokenHash = priorToken
      ? createHash('sha256').update(priorToken).digest('hex')
      : null;
    const joined = await prisma.$transaction(async (tx) => {
      let invite = await tx.invite.findUnique({ where: lookup });
      if (!invite) return { kind: 'not-found' as const };
      await tx.$queryRaw`SELECT "id" FROM "Invite" WHERE "id" = ${invite.id}::uuid FOR UPDATE`;
      invite = await tx.invite.findUnique({ where: { id: invite.id } });
      if (!invite) return { kind: 'not-found' as const };
      const incident = await tx.incident.findUnique({ where: { id: invite.incidentId } });
      const now = Date.now();
      if (!incident || incident.status !== 'active') {
        return { kind: 'gone' as const };
      }

      if (priorTokenHash && priorToken) {
        const priorSession = await tx.session.findFirst({
          where: {
            incidentId: invite.incidentId,
            tokenHash: priorTokenHash,
            revokedAt: null,
          },
          include: { participant: true },
        });
        if (priorSession && priorSession.participant.leftAt === null) {
          const existingParticipant = priorSession.participant;
          return {
            kind: 'rejoined' as const,
            incident,
            participant: {
              id: existingParticipant.id,
              incidentId: existingParticipant.incidentId,
              displayName: existingParticipant.displayName,
              organization: existingParticipant.organization,
              role: existingParticipant.role,
              ...(existingParticipant.team ? { team: existingParticipant.team } : {}),
              joinedAt: Number(existingParticipant.joinedAt),
              deviceKind: existingParticipant.deviceKind,
              lastSeenAt: Number(existingParticipant.lastSeenAt),
            },
            sessionToken: priorToken,
          };
        }
      }

      if (
        invite.revokedAt !== null ||
        (invite.expiresAt !== null && Number(invite.expiresAt) <= now) ||
        (invite.maxUses !== null && invite.uses >= invite.maxUses)
      ) {
        return { kind: 'gone' as const };
      }

      await tx.invite.update({ where: { id: invite.id }, data: { uses: { increment: 1 } } });
      const participantId = randomUUID();
      const sessionToken = randomBytes(32).toString('base64url');
      const participant = {
        id: participantId,
        incidentId: invite.incidentId,
        displayName: input.displayName,
        organization: input.organization ?? 'Responder',
        role: input.role,
        ...(input.team ? { team: input.team } : {}),
        joinedAt: now,
        deviceKind: input.deviceKind,
        lastSeenAt: now,
      };
      await tx.participant.create({
        data: {
          ...participant,
          joinedAt: BigInt(now),
          lastSeenAt: BigInt(now),
        },
      });
      await tx.session.create({
        data: {
          id: randomUUID(),
          incidentId: invite.incidentId,
          participantId,
          tokenHash: createHash('sha256').update(sessionToken).digest('hex'),
          createdAt: BigInt(now),
        },
      });
      return { kind: 'joined' as const, incident, participant, sessionToken };
    });
    if (joined.kind === 'not-found') {
      return reply.code(404).send({ message: 'This invite is invalid or no longer active.' });
    }
    if (joined.kind === 'gone') {
      return reply.code(410).send({ message: 'This invite is no longer active.' });
    }

    if (joined.kind === 'joined') {
      await eventStore.append(
        joined.incident.id,
        'participant.joined',
        { kind: 'participant', id: joined.participant.id },
        joined.participant.joinedAt,
        joined.participant,
      );
    }
    setIncidentSessionCookies(reply, joined.incident.id, joined.sessionToken);
    return reply.code(joined.kind === 'joined' ? 201 : 200).send({
      incident: toIncident(joined.incident),
      participant: joined.participant,
      sessionToken: joined.sessionToken,
      rejoined: joined.kind === 'rejoined',
      serverTime: Date.now(),
    });
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id', async (request, reply) => {
    const { id } = request.params;
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ message: 'Incident not found.' });
    }
    if (!(await requireIncidentSession(request, reply, prisma, id))) return reply;
    const incident = await findIncident(prisma, id);
    if (!incident) return reply.code(404).send({ message: 'Incident not found.' });
    return { incident: toIncident(incident), serverTime: Date.now() };
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/state', async (request, reply) => {
    const { id } = request.params;
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ message: 'Incident not found.' });
    }
    const session = await requireIncidentSession(request, reply, prisma, id);
    if (!session) return reply;
    const incident = await findIncident(prisma, id);
    if (!incident) return reply.code(404).send({ message: 'Incident not found.' });
    const [participants, participantEvents, positionEvents] = await Promise.all([
      prisma.participant.findMany({
        where: { incidentId: id, leftAt: null },
        orderBy: { joinedAt: 'asc' },
      }),
      prisma.event.findMany({
        where: { incidentId: id, type: 'participant.updated' },
        orderBy: { seq: 'asc' },
      }),
      prisma.event.findMany({
        where: { incidentId: id, type: 'position.sampled' },
        orderBy: { seq: 'desc' },
        take: 500,
      }),
    ]);
    const joinTimes = new Map<string, number>();
    for (const event of participantEvents) {
      const payload = jsonRecord(event.payload);
      if (typeof payload?.participantId === 'string' && typeof payload.joinMs === 'number') {
        joinTimes.set(payload.participantId, payload.joinMs);
      }
    }
    const positions = new Map<string, { lat: number; lng: number; source: 'gps' | 'manual' }>();
    for (const event of positionEvents) {
      const payload = jsonRecord(event.payload);
      if (
        typeof payload?.participantId === 'string' &&
        typeof payload.lat === 'number' &&
        typeof payload.lng === 'number' &&
        !positions.has(payload.participantId)
      ) {
        positions.set(payload.participantId, {
          lat: payload.lat,
          lng: payload.lng,
          source: payload.source === 'manual' ? 'manual' : 'gps',
        });
      }
    }
    return {
      incident: toIncident(incident),
      participants: participants.map((participant) => ({
        id: participant.id,
        displayName: participant.displayName,
        organization: participant.organization,
        role: participant.role,
        ...(participant.team ? { team: participant.team } : {}),
        joinedAt: Number(participant.joinedAt),
        joinMs: joinTimes.get(participant.id) ?? null,
        position: positions.get(participant.id) ?? null,
        isSelf: participant.id === session.participantId,
      })),
      serverTime: Date.now(),
    };
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/join-metric', async (request, reply) => {
    const { id } = request.params;
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ message: 'Incident not found.' });
    }
    const session = await requireIncidentSession(request, reply, prisma, id);
    if (!session) return reply;
    const parsed = joinMetricBodySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ message: 'Provide a valid join time.' });
    const now = Date.now();
    await eventStore.append(
      id,
      'participant.updated',
      { kind: 'participant', id: session.participant.id },
      now,
      { participantId: session.participant.id, joinMs: parsed.data.joinMs },
    );
    return { recorded: true };
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/positions', async (request, reply) => {
    const { id } = request.params;
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ message: 'Incident not found.' });
    }
    const session = await requireIncidentSession(request, reply, prisma, id);
    if (!session) return reply;
    const parsed = positionBodySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ message: 'Provide valid location data.' });
    const now = Date.now();
    const result = await recordPosition(prisma, eventStore, {
      incidentId: id,
      subjectKind: 'participant',
      subjectId: session.participant.id,
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      ...(parsed.data.accuracyM !== undefined ? { accuracy: parsed.data.accuracyM } : {}),
      source: parsed.data.source,
      capturedAt: parsed.data.capturedAt ?? now,
      receivedAt: now,
      actor: { kind: 'participant', id: session.participant.id },
      occurredAt: now,
    });
    return { sampleId: result.sampleId, recorded: true };
  });

  app.get('/api/sites', async (request, reply) => {
    if (!requireOperator(request, reply, config)) return reply;
    return { sites: listSites() };
  });

  app.get<{ Params: { id: string } }>('/api/sites/:id', async (request, reply) => {
    if (!requireOperator(request, reply, config)) return reply;
    const { id } = request.params;
    const site = getSite(id);
    if (!site) return reply.code(404).send({ message: 'Site not found.' });
    return reply.type('application/geo+json').send(site);
  });

  app.get<{ Params: { id: string; siteId: string } }>(
    '/api/incidents/:id/sites/:siteId',
    async (request, reply) => {
      const { id, siteId } = request.params;
      if (!z.string().uuid().safeParse(id).success) {
        return reply.code(404).send({ message: 'Incident not found.' });
      }
      if (!(await findAuthenticatedParticipant(request, prisma, id))) {
        return reply.code(401).send({ message: 'Incident participant authentication required.' });
      }
      const incident = await findIncident(prisma, id);
      if (!incident || incident.siteId !== siteId) {
        return reply.code(404).send({ message: 'Site not found for this incident.' });
      }
      const site = getSite(siteId);
      if (!site) return reply.code(404).send({ message: 'Site not found.' });
      return reply.type('application/geo+json').send(site);
    },
  );
}

async function findIncident(prisma: PrismaClient, id: string): Promise<IncidentRow | null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  return prisma.incident.findUnique({ where: { id } });
}
