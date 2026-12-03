import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import {
  deviceKindSchema,
  FEED_EVENT_TYPES,
  droneRequestQueue,
  eventVisibleTo,
  type DroneRequest,
  incidentTypeSchema,
  latLngSchema,
  phoneNumberSchema,
} from '@lir/shared';
import { z } from 'zod';
import {
  extractIncidentSessionToken,
  findSessionFromRequest,
  requireIncidentSession,
  requireRole,
  resolveIncidentSession,
} from './auth/incidentSession.js';
import {
  MEDIA_URL_TTL_SECONDS,
  signMediaUrl,
  verifyMediaUrl,
  type MediaVariant,
} from './auth/mediaSignature.js';
import { checkOperatorPasscode } from './auth/operatorPasscode.js';
import {
  OPS_SESSION_COOKIE,
  OPS_SESSION_TTL_SECONDS,
  signOperatorSession,
  verifyOperatorSession,
} from './auth/opsSession.js';
import type { Config } from './config.js';
import type { CsiGateway } from './csi/index.js';
import type { EventStore } from './events/eventStore.js';
import { recordPosition } from './positions/recordPosition.js';
import type { PrioritySendScheduler } from './realtime/scheduler.js';
import { shareSnapshot, shareSnapshotBodySchema } from './snapshots/shareSnapshot.js';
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
    phone: phoneNumberSchema.optional(),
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
const assignTeamBodySchema = z
  .object({ team: z.string().trim().min(1).max(80).nullable() })
  .strict();
const assignRoleBodySchema = z
  .object({ role: z.enum(['commander', 'operator', 'field', 'remote', 'observer']) })
  .strict();
const startDroneStreamBodySchema = z
  .object({
    droneId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(80).optional(),
    model: z.string().trim().min(1).max(80).optional(),
    fps: z.number().min(1).max(10).default(5),
    frameBytes: z.number().int().min(256).max(32_768).default(2_500),
  })
  .strict();
const stopDroneStreamBodySchema = z
  .object({
    droneId: z.string().uuid().optional(),
  })
  .strict();
const endIncidentBodySchema = z.object({ confirmation: z.literal('END') }).strict();
const createHandoverBodySchema = z
  .object({
    note: z.string().trim().min(1).max(4000),
    targetParticipantId: z.string().uuid().optional(),
    targetInviteId: z.string().uuid().optional(),
  })
  .strict()
  .refine((input) => Boolean(input.targetParticipantId) !== Boolean(input.targetInviteId));
const createTeamBodySchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
const mediaVariantSchema = z.enum(['original', 'thumbnail']).default('original');
const inlineMediaMimeTypes = new Set([
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/mp4',
  'video/mp4',
  'video/webm',
]);

const JOIN_CODE_LIMIT = 10;
const JOIN_CODE_WINDOW_MS = 60_000;
const JOIN_CODE_LOCKOUT_MS = 15 * 60_000;

class IncidentCommandError extends Error {
  constructor(
    readonly statusCode: 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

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

function jsonRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function setIncidentSessionCookies(reply: FastifyReply, incidentId: string, token: string) {
  const cookie = (path: string) =>
    `${incidentSessionCookie}=${token}; Path=${path}; HttpOnly; Secure; SameSite=Lax`;
  reply.header('set-cookie', [cookie(`/i/${incidentId}`), cookie(`/api/incidents/${incidentId}`)]);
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

function buildSyntheticVideoFrameData(label: string, targetBytes: number): string {
  const header = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#101828"/><text x="16" y="34" fill="#34d399" font-family="monospace" font-size="14">${label}</text>`;
  const footer = '</svg>';
  const prefix = `data:image/svg+xml;utf8,${encodeURIComponent(header)}`;
  const suffix = encodeURIComponent(footer);
  const paddingLength = Math.max(0, targetBytes - prefix.length - suffix.length - 12);
  const comment =
    paddingLength > 0 ? encodeURIComponent(`<!--${'a'.repeat(paddingLength)}-->`) : '';
  return `${prefix}${comment}${suffix}`;
}

export function registerApiRoutes(
  app: FastifyInstance,
  config: Config,
  prisma: PrismaClient,
  eventStore: EventStore,
  getScheduler?: () => PrioritySendScheduler | undefined,
  getCsi?: () => CsiGateway | undefined,
): void {
  const activeDroneStreams = new Map<string, ReturnType<typeof setInterval>>();

  const stopIncidentStreams = (incidentId: string, specificDroneId?: string) => {
    for (const [key, timer] of activeDroneStreams.entries()) {
      if (
        specificDroneId
          ? key === `${incidentId}:${specificDroneId}`
          : key.startsWith(`${incidentId}:`)
      ) {
        clearInterval(timer);
        activeDroneStreams.delete(key);
      }
    }
  };

  app.addHook('onClose', () => {
    for (const timer of activeDroneStreams.values()) {
      clearInterval(timer);
    }
    activeDroneStreams.clear();
  });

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

  app.get<{ Params: { id: string } }>('/api/ops/incidents/:id/review', async (request, reply) => {
    if (!requireOperator(request, reply, config)) return reply;
    const { id } = request.params;
    const incident = await findIncident(prisma, id);
    if (!incident) return reply.code(404).send({ message: 'Incident not found.' });
    const [events, participants, teamCount] = await Promise.all([
      eventStore.list(id, { limit: 5000 }),
      prisma.participant.findMany({
        where: { incidentId: id },
        select: { id: true, displayName: true, organization: true, role: true },
      }),
      prisma.incidentTeam.count({ where: { incidentId: id } }),
    ]);
    return {
      incident: toIncident(incident),
      events,
      participants,
      participantCount: participants.length,
      teamCount,
      serverTime: Date.now(),
    };
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/invites', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
    handler: async (request) => {
      const { id } = request.params;
      const invites = await prisma.invite.findMany({
        where: { incidentId: id },
        orderBy: { createdAt: 'desc' },
      });
      return { invites: invites.map(publicInvite), serverTime: Date.now() };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/invites', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
    handler: async (request, reply) => {
      const { id } = request.params;
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const manager = authorization.participant;
      const incident = authorization.incident;
      if (incident.status !== 'active') {
        return reply
          .code(409)
          .send({ message: 'Invites cannot be created for an ended incident.' });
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
    },
  });

  app.delete<{ Params: { id: string; inviteId: string } }>('/api/incidents/:id/invites/:inviteId', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
    handler: async (request, reply) => {
      const { id, inviteId } = request.params;
      if (!z.string().uuid().safeParse(inviteId).success) {
        return reply.code(404).send({ message: 'Invite not found.' });
      }
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const manager = authorization.participant;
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
  });

  app.get<{ Params: { id: string; mediaId: string } }>('/api/incidents/:id/media/:mediaId/url', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const { id, mediaId } = request.params;
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      if (!z.string().uuid().safeParse(mediaId).success) {
        return reply.code(404).send({ message: 'Media not found.' });
      }
      const media = await prisma.media.findFirst({
        where: { id: mediaId, incidentId: id },
        select: { id: true },
      });
      if (!media) return reply.code(404).send({ message: 'Media not found.' });

      const query = request.query as { variant?: unknown };
      const parsedVariant = mediaVariantSchema.safeParse(query.variant ?? 'original');
      if (!parsedVariant.success) {
        return reply.code(400).send({ message: 'Provide a valid media variant.' });
      }
      const variant: MediaVariant = parsedVariant.data;
      const expiresAt = Date.now() + MEDIA_URL_TTL_SECONDS * 1000;
      const signature = signMediaUrl(
        config.SESSION_SECRET,
        id,
        mediaId,
        authorization.sessionId,
        variant,
        expiresAt,
      );
      const params = new URLSearchParams({
        session: authorization.sessionId,
        variant,
        expires: String(expiresAt),
        signature,
      });
      return {
        url: `/api/incidents/${id}/media/${mediaId}?${params.toString()}`,
        expiresAt,
      };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/end', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner')],
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      if (authorization.participant.id !== authorization.incident.ownerParticipantId) {
        return reply.code(403).send({ message: 'Only the current incident owner can end it.' });
      }
      const parsed = endIncidentBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ message: 'Type END to confirm closing this incident.' });
      }
      const endedAt = Date.now();
      const { id } = request.params;
      try {
        await eventStore.appendAnd(
          authorization.incident.id,
          'incident.ended',
          { kind: 'participant', id: authorization.participant.id },
          endedAt,
          { endedAt, closedBy: authorization.participant.displayName },
          async (tx) => {
            const currentIncident = await tx.incident.findUnique({ where: { id } });
            if (
              !currentIncident ||
              currentIncident.ownerParticipantId !== authorization.participant.id
            ) {
              throw new IncidentCommandError(403, 'Only the current incident owner can end it.');
            }
            await tx.session.updateMany({
              where: { incidentId: id, revokedAt: null },
              data: { revokedAt: BigInt(endedAt) },
            });
            await tx.invite.updateMany({
              where: { incidentId: id, revokedAt: null },
              data: { revokedAt: BigInt(endedAt) },
            });
          },
        );
      } catch (error) {
        if (error instanceof IncidentCommandError) {
          return reply.code(error.statusCode).send({ message: error.message });
        }
        throw error;
      }
      stopIncidentStreams(id);
      return {
        incident: {
          ...toIncident(authorization.incident),
          status: 'ended',
          endedAt,
        },
        closedBy: authorization.participant.displayName,
      };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/handovers', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner')],
    handler: async (request, reply) => {
      const { id } = request.params;
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      if (authorization.participant.id !== authorization.incident.ownerParticipantId) {
        return reply.code(403).send({ message: 'Only the current incident owner can hand over.' });
      }
      const parsed = createHandoverBodySchema.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ message: 'Provide a handover note and recipient.' });

      const input = parsed.data;
      const handoverId = randomUUID();
      const createdAt = Date.now();
      const payload = {
        note: input.note,
        createdBy: authorization.participant.id,
        createdAt,
        handoverId,
        ...(input.targetParticipantId ? { targetParticipantId: input.targetParticipantId } : {}),
        ...(input.targetInviteId ? { targetInviteId: input.targetInviteId } : {}),
      };
      try {
        await eventStore.appendAnd(
          id,
          'handover.note',
          { kind: 'participant', id: authorization.participant.id },
          createdAt,
          payload,
          async (tx) => {
            const currentIncident = await tx.incident.findUnique({ where: { id } });
            if (
              !currentIncident ||
              currentIncident.ownerParticipantId !== authorization.participant.id
            ) {
              throw new IncidentCommandError(403, 'Only the current incident owner can hand over.');
            }
            if (input.targetParticipantId) {
              const target = await tx.participant.findFirst({
                where: {
                  id: input.targetParticipantId,
                  incidentId: id,
                  leftAt: null,
                },
              });
              if (!target || target.id === authorization.participant.id) {
                throw new IncidentCommandError(404, 'Choose another active incident participant.');
              }
            } else if (input.targetInviteId) {
              const targetInvite = await tx.invite.findFirst({
                where: {
                  id: input.targetInviteId,
                  incidentId: id,
                  revokedAt: null,
                  maxUses: 1,
                  uses: 0,
                },
              });
              if (
                !targetInvite ||
                (targetInvite.expiresAt !== null && Number(targetInvite.expiresAt) <= createdAt)
              ) {
                throw new IncidentCommandError(
                  404,
                  'Choose an unused, single-use invite for the new commander.',
                );
              }
            }
            await tx.handoverOffer.create({
              data: {
                id: handoverId,
                incidentId: id,
                fromParticipantId: authorization.participant.id,
                targetParticipantId: input.targetParticipantId ?? null,
                targetInviteId: input.targetInviteId ?? null,
                note: input.note,
                status: 'pending',
                createdAt: BigInt(createdAt),
              },
            });
          },
        );
      } catch (error) {
        if (error instanceof IncidentCommandError) {
          return reply.code(error.statusCode).send({ message: error.message });
        }
        throw error;
      }
      return reply.code(201).send({ handover: { id: handoverId, note: input.note, createdAt } });
    },
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/handovers/pending', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const session = await prisma.session.findUnique({
        where: { id: authorization.sessionId },
        select: { inviteId: true },
      });
      const handover = await prisma.handoverOffer.findFirst({
        where: {
          incidentId: request.params.id,
          status: 'pending',
          OR: [
            { targetParticipantId: authorization.participant.id },
            ...(session?.inviteId ? [{ targetInviteId: session.inviteId }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!handover) return { handover: null };
      const from = await prisma.participant.findUnique({
        where: { id: handover.fromParticipantId },
        select: { displayName: true },
      });
      return {
        handover: {
          id: handover.id,
          note: handover.note,
          createdAt: Number(handover.createdAt),
          fromParticipantId: handover.fromParticipantId,
          fromDisplayName: from?.displayName ?? 'Incident owner',
        },
      };
    },
  });

  app.post<{ Params: { id: string; handoverId: string } }>(
    '/api/incidents/:id/handovers/:handoverId/accept',
    {
      preHandler: requireIncidentSession('id', prisma),
      handler: async (request, reply) => {
        const { id, handoverId } = request.params;
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        const [handover, session] = await Promise.all([
          prisma.handoverOffer.findFirst({ where: { id: handoverId, incidentId: id } }),
          prisma.session.findUnique({
            where: { id: authorization.sessionId },
            select: { inviteId: true },
          }),
        ]);
        if (!handover) return reply.code(404).send({ message: 'Handover offer not found.' });
        if (handover.status !== 'pending') {
          return reply.code(409).send({ message: 'This handover offer is no longer pending.' });
        }
        if (
          handover.targetParticipantId !== authorization.participant.id &&
          (!session?.inviteId || handover.targetInviteId !== session.inviteId)
        ) {
          return reply.code(403).send({ message: 'This handover offer is for another recipient.' });
        }

        const acceptedAt = Date.now();
        try {
          await eventStore.appendAnd(
            id,
            'ownership.transferred',
            { kind: 'participant', id: authorization.participant.id },
            acceptedAt,
            {
              fromParticipantId: handover.fromParticipantId,
              toParticipantId: authorization.participant.id,
            },
            async (tx) => {
              await tx.$queryRaw`SELECT "id" FROM "HandoverOffer" WHERE "id" = ${handoverId}::uuid FOR UPDATE`;
              const current = await tx.handoverOffer.findUnique({ where: { id: handoverId } });
              const incident = await tx.incident.findUnique({ where: { id } });
              const targetParticipant = await tx.participant.findUnique({
                where: { id: authorization.participant.id },
                select: { leftAt: true },
              });
              const invitedRecipient =
                current?.targetInviteId !== null && session?.inviteId === current?.targetInviteId;
              if (
                !current ||
                current.status !== 'pending' ||
                !incident ||
                !targetParticipant ||
                targetParticipant.leftAt !== null ||
                incident.ownerParticipantId !== current.fromParticipantId ||
                (current.targetParticipantId !== authorization.participant.id && !invitedRecipient)
              ) {
                throw new IncidentCommandError(409, 'This handover offer is no longer available.');
              }
              await tx.participant.update({
                where: { id: current.fromParticipantId },
                data: { role: 'commander' },
              });
              await tx.participant.update({
                where: { id: authorization.participant.id },
                data: { role: 'owner' },
              });
              await tx.incident.update({
                where: { id },
                data: { ownerParticipantId: authorization.participant.id },
              });
              await tx.handoverOffer.update({
                where: { id: handoverId },
                data: { status: 'accepted', respondedAt: BigInt(acceptedAt) },
              });
              await tx.handoverOffer.updateMany({
                where: { incidentId: id, status: 'pending', id: { not: handoverId } },
                data: { status: 'superseded', respondedAt: BigInt(acceptedAt) },
              });
            },
          );
        } catch (error) {
          if (error instanceof IncidentCommandError) {
            return reply.code(error.statusCode).send({ message: error.message });
          }
          throw error;
        }
        return { accepted: true, transferredAt: acceptedAt };
      },
    },
  );

  app.post<{ Params: { id: string } }>('/api/incidents/:id/teams', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
    handler: async (request, reply) => {
      const { id } = request.params;
      const parsed = createTeamBodySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ message: 'Provide a valid team name.' });
      const existing = await prisma.incidentTeam.findUnique({
        where: { incidentId_name: { incidentId: id, name: parsed.data.name } },
      });
      if (existing)
        return reply.code(409).send({ message: 'A team with that name already exists.' });
      const team = await prisma.incidentTeam.create({
        data: {
          id: randomUUID(),
          incidentId: id,
          name: parsed.data.name,
          capacity: 4,
          createdAt: BigInt(Date.now()),
        },
      });
      return reply.code(201).send({
        team: { id: team.id, name: team.name, capacity: team.capacity },
      });
    },
  });

  app.patch<{ Params: { id: string; participantId: string } }>(
    '/api/incidents/:id/participants/:participantId/team',
    {
      preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
      handler: async (request, reply) => {
        const { id, participantId } = request.params;
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        if (!z.string().uuid().safeParse(participantId).success) {
          return reply.code(404).send({ message: 'Participant not found.' });
        }
        const parsed = assignTeamBodySchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ message: 'Provide a valid team.' });
        const participant = await prisma.participant.findFirst({
          where: { id: participantId, incidentId: id, leftAt: null },
        });
        if (!participant) return reply.code(404).send({ message: 'Participant not found.' });
        const updated = await prisma.participant.update({
          where: { id: participantId },
          data: { team: parsed.data.team },
        });
        await eventStore.append(
          id,
          'participant.updated',
          { kind: 'participant', id: authorization.participant.id },
          Date.now(),
          { participantId, team: parsed.data.team },
        );
        return {
          participant: {
            id: updated.id,
            team: updated.team,
          },
        };
      },
    },
  );

  app.patch<{ Params: { id: string; participantId: string } }>(
    '/api/incidents/:id/participants/:participantId/role',
    {
      preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
      handler: async (request, reply) => {
        const { id, participantId } = request.params;
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        if (!z.string().uuid().safeParse(participantId).success) {
          return reply.code(404).send({ message: 'Participant not found.' });
        }
        const parsed = assignRoleBodySchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ message: 'Provide a valid role.' });
        const participant = await prisma.participant.findFirst({
          where: { id: participantId, incidentId: id, leftAt: null },
        });
        if (!participant) return reply.code(404).send({ message: 'Participant not found.' });
        if (participant.role === 'owner') {
          return reply.code(409).send({ message: 'The incident owner role cannot be changed.' });
        }
        const updated = await prisma.participant.update({
          where: { id: participantId },
          data: { role: parsed.data.role },
        });
        await eventStore.append(
          id,
          'participant.updated',
          { kind: 'participant', id: authorization.participant.id },
          Date.now(),
          { participantId, role: parsed.data.role },
        );
        return { participant: { id: updated.id, role: updated.role } };
      },
    },
  );

  app.delete<{ Params: { id: string; participantId: string } }>(
    '/api/incidents/:id/participants/:participantId',
    {
      preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'commander')],
      handler: async (request, reply) => {
        const { id, participantId } = request.params;
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        if (!z.string().uuid().safeParse(participantId).success) {
          return reply.code(404).send({ message: 'Participant not found.' });
        }
        const participant = await prisma.participant.findFirst({
          where: { id: participantId, incidentId: id, leftAt: null },
        });
        if (!participant) return reply.code(404).send({ message: 'Participant not found.' });
        if (participant.role === 'owner') {
          return reply.code(409).send({ message: 'The incident owner cannot be removed.' });
        }
        const leftAt = Date.now();
        await prisma.$transaction([
          prisma.participant.update({
            where: { id: participantId },
            data: { leftAt: BigInt(leftAt), presenceStatus: 'disconnected' },
          }),
          prisma.session.updateMany({
            where: { incidentId: id, participantId, revokedAt: null },
            data: { revokedAt: BigInt(leftAt) },
          }),
        ]);
        await eventStore.append(
          id,
          'participant.left',
          { kind: 'participant', id: authorization.participant.id },
          leftAt,
          { participantId, leftAt },
        );
        return { removed: true };
      },
    },
  );

  app.post<{ Params: { id: string } }>('/api/incidents/:id/leave', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const leftAt = Date.now();
      await prisma.$transaction([
        prisma.participant.update({
          where: { id: authorization.participant.id },
          data: { leftAt: BigInt(leftAt), presenceStatus: 'disconnected' },
        }),
        prisma.session.updateMany({
          where: {
            incidentId: authorization.incident.id,
            participantId: authorization.participant.id,
            revokedAt: null,
          },
          data: { revokedAt: BigInt(leftAt) },
        }),
      ]);
      await eventStore.append(
        authorization.incident.id,
        'participant.left',
        { kind: 'participant', id: authorization.participant.id },
        leftAt,
        { participantId: authorization.participant.id, leftAt },
      );
      return { left: true, leftAt };
    },
  });

  app.get<{ Params: { id: string; mediaId: string } }>('/api/incidents/:id/media/:mediaId', {
    preHandler: async (request, reply) => {
      const { id, mediaId } = request.params;
      if (
        !z.string().uuid().safeParse(id).success ||
        !z.string().uuid().safeParse(mediaId).success
      ) {
        return reply.code(404).send({ message: 'Media not found.' });
      }
      const incidentStatus = await prisma.incident.findUnique({
        where: { id },
        select: { status: true },
      });
      if (incidentStatus?.status === 'ended') {
        return reply.code(410).send({ message: 'This incident has ended.' });
      }
      const query = request.query as {
        variant?: unknown;
        expires?: unknown;
        session?: unknown;
        signature?: unknown;
      };
      const parsedVariant = mediaVariantSchema.safeParse(query.variant ?? 'original');
      const expiresAt =
        typeof query.expires === 'string' && /^\d+$/.test(query.expires)
          ? Number(query.expires)
          : Number.NaN;
      if (
        parsedVariant.success &&
        typeof query.session === 'string' &&
        z.string().uuid().safeParse(query.session).success &&
        typeof query.signature === 'string' &&
        verifyMediaUrl(
          config.SESSION_SECRET,
          id,
          mediaId,
          query.session,
          parsedVariant.data,
          expiresAt,
          query.signature,
        )
      ) {
        const session = await prisma.session.findFirst({
          where: { id: query.session, incidentId: id },
          include: { participant: true, incident: true },
        });
        if (!session) {
          return reply.code(401).send({ message: 'Incident participant authentication required.' });
        }
        if (session.incident.status !== 'active') {
          return reply.code(410).send({ message: 'This incident has ended.' });
        }
        if (session.revokedAt !== null || session.participant.leftAt !== null) {
          return reply.code(401).send({ message: 'Incident participant authentication required.' });
        }
        reply.header('cache-control', 'private, no-store');
        reply.header('vary', 'cookie, authorization');
        reply.header('referrer-policy', 'no-referrer');
        return;
      }

      const sessionResult = await resolveIncidentSession(request, 'id', prisma);
      if ('statusCode' in sessionResult) {
        return reply.code(sessionResult.statusCode).send({ message: sessionResult.message });
      }
      request.incidentSession = sessionResult.authorization;
      reply.header('cache-control', 'private, no-store');
      reply.header('vary', 'cookie, authorization');
    },
    handler: async (request, reply) => {
      const { id, mediaId } = request.params;
      const query = request.query as { variant?: unknown };
      const parsedVariant = mediaVariantSchema.safeParse(query.variant ?? 'original');
      if (!parsedVariant.success) {
        return reply.code(400).send({ message: 'Provide a valid media variant.' });
      }
      const media = await prisma.media.findFirst({
        where: { id: mediaId, incidentId: id },
      });
      if (!media) return reply.code(404).send({ message: 'Media not found.' });
      if (!inlineMediaMimeTypes.has(media.mime.toLowerCase())) {
        return reply.code(415).send({ message: 'This media type cannot be served inline.' });
      }

      const storedPath = parsedVariant.data === 'thumbnail' ? media.thumbUrl : media.url;
      const file = await resolveStoredMediaPath(config.UPLOAD_DIR, storedPath);
      if (!file) return reply.code(404).send({ message: 'Media not found.' });

      reply
        .type(media.mime)
        .header('content-length', file.size)
        .header('content-disposition', `inline; filename="${media.id}"`)
        .header('x-content-type-options', 'nosniff')
        // The web app runs on another origin; the URL itself is signed and session-bound.
        .header('cross-origin-resource-policy', 'cross-origin');
      return reply.send(createReadStream(file.path));
    },
  });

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
    const session = await findSessionFromRequest(request, prisma);
    const canRejoin =
      session?.incidentId === incident.id &&
      session.revokedAt === null &&
      session.participant.leftAt === null;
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

    const priorToken = extractIncidentSessionToken(request);
    const priorTokenHash = priorToken
      ? createHash('sha256').update(priorToken).digest('hex')
      : null;
    const joined = await prisma.$transaction(async (tx) => {
      let invite = await tx.invite.findUnique({ where: lookup });
      if (!invite) return { kind: 'not-found' as const };
      await tx.$queryRaw`SELECT "id" FROM "Incident" WHERE "id" = ${invite.incidentId}::uuid FOR UPDATE`;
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
          inviteId: invite.id,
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
        // The phone number lives only in the event log (for "Call"), not the row.
        { ...joined.participant, ...(parsed.data.phone ? { phone: parsed.data.phone } : {}) },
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

  app.get<{ Params: { id: string } }>('/api/incidents/:id', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      return { incident: toIncident(authorization.incident), serverTime: Date.now() };
    },
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/state', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const { id } = request.params;
      const [participants, participantEvents, positionEvents, incidentTeams] = await Promise.all([
        prisma.participant.findMany({
          where: { incidentId: id },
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
        prisma.incidentTeam.findMany({
          where: { incidentId: id },
          orderBy: { name: 'asc' },
        }),
      ]);
      const joinTimes = new Map<string, number>();
      for (const event of participantEvents) {
        const payload = jsonRecord(event.payload);
        if (typeof payload?.participantId === 'string' && typeof payload.joinMs === 'number') {
          joinTimes.set(payload.participantId, payload.joinMs);
        }
      }
      const positions = new Map<
        string,
        { lat: number; lng: number; source: 'gps' | 'manual'; recordedAt: number }
      >();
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
            recordedAt: Number(event.recordedAt),
          });
        }
      }
      const teamsByName = new Map(
        incidentTeams.map((team) => [team.name, { name: team.name, capacity: team.capacity }]),
      );
      for (const participant of participants) {
        if (participant.team && !teamsByName.has(participant.team)) {
          teamsByName.set(participant.team, { name: participant.team, capacity: 4 });
        }
      }
      return {
        incident: toIncident(authorization.incident),
        teams: Array.from(teamsByName.values()).sort((left, right) =>
          left.name.localeCompare(right.name),
        ),
        participants: participants.map((participant) => ({
          id: participant.id,
          displayName: participant.displayName,
          organization: participant.organization,
          role: participant.role,
          ...(participant.team ? { team: participant.team } : {}),
          joinedAt: Number(participant.joinedAt),
          leftAt: participant.leftAt === null ? null : Number(participant.leftAt),
          presenceStatus: participant.presenceStatus,
          lastHeartbeatAt:
            participant.lastHeartbeatAt === null ? null : Number(participant.lastHeartbeatAt),
          batteryPercent: participant.batteryPercent,
          deviceKind: participant.deviceKind,
          lastSeenAt: Number(participant.lastSeenAt),
          joinMs: joinTimes.get(participant.id) ?? null,
          position: positions.get(participant.id) ?? null,
          isSelf: participant.id === authorization.participant.id,
        })),
        serverTime: Date.now(),
      };
    },
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/drones', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const { id } = request.params;
      if (!request.incidentSession) {
        return reply.code(401).send({ message: 'Incident session required.' });
      }
      const assignments = await prisma.incidentDrone.findMany({
        where: { incidentId: id, detachedAt: null },
        include: { drone: true },
        orderBy: { attachedAt: 'asc' },
      });
      return {
        drones: assignments.map(({ drone, attachedAt }) => ({
          id: drone.id,
          name: drone.name,
          model: drone.model,
          source: drone.source,
          capabilities: drone.capabilities,
          status: drone.status,
          lastTelemetryAt: Number(drone.lastTelemetryAt),
          attachedAt: Number(attachedAt),
        })),
        serverTime: Date.now(),
      };
    },
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/drones/available', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'operator')],
    handler: async (request, reply) => {
      if (!request.incidentSession) {
        return reply.code(401).send({ message: 'Incident session required.' });
      }
      const csi = getCsi?.();
      if (csi) {
        return {
          drones: await csi.listAvailableDrones(request.params.id),
          serverTime: Date.now(),
        };
      }
      const [dbDrones, activeAssignments] = await Promise.all([
        prisma.drone.findMany({ orderBy: { name: 'asc' } }),
        prisma.incidentDrone.findMany({
          where: { incidentId: request.params.id, detachedAt: null },
          select: { droneId: true },
        }),
      ]);
      const attachedSet = new Set(activeAssignments.map((row) => row.droneId));
      return {
        drones: dbDrones.map((drone) => ({
          id: drone.id,
          name: drone.name,
          model: drone.model,
          source: drone.source,
          capabilities: drone.capabilities,
          streams: [],
          status: drone.status,
          sourceConnected: drone.status === 'connected',
          linkLost: drone.status === 'disconnected',
          lastTelemetryAt: Number(drone.lastTelemetryAt),
          latestTelemetry: null,
          attached: attachedSet.has(drone.id),
        })),
        serverTime: Date.now(),
      };
    },
  });

  app.post<{ Params: { id: string; droneId: string } }>(
    '/api/incidents/:id/drones/:droneId/attach',
    {
      preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'operator')],
      handler: async (request, reply) => {
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        const { id, droneId } = request.params;
        if (!z.string().uuid().safeParse(droneId).success) {
          return reply.code(400).send({ message: 'Provide a valid droneId.' });
        }
        const actor = { kind: 'participant' as const, id: authorization.participant.id };
        const csi = getCsi?.();
        if (csi) {
          const attached = await csi.attachDroneToIncident(id, droneId, actor);
          if (!attached) return reply.code(404).send({ message: 'Drone not found.' });
          return { attached: true, drone: attached };
        }
        const existing = await prisma.drone.findUnique({ where: { id: droneId } });
        if (!existing) return reply.code(404).send({ message: 'Drone not found.' });
        const now = Date.now();
        await prisma.incidentDrone.upsert({
          where: { incidentId_droneId: { incidentId: id, droneId } },
          create: { incidentId: id, droneId, attachedAt: BigInt(now) },
          update: { detachedAt: null },
        });
        await eventStore.append(id, 'drone.registered', actor, now, {
          id: existing.id,
          name: existing.name,
          model: existing.model,
          source: existing.source,
          capabilities: existing.capabilities,
          status: existing.status,
          lastTelemetryAt: Number(existing.lastTelemetryAt),
        });
        return {
          attached: true,
          drone: {
            id: existing.id,
            name: existing.name,
            model: existing.model,
            source: existing.source,
            capabilities: existing.capabilities,
            status: existing.status,
            lastTelemetryAt: Number(existing.lastTelemetryAt),
            attached: true,
          },
        };
      },
    },
  );

  app.post<{ Params: { id: string; droneId: string } }>(
    '/api/incidents/:id/drones/:droneId/detach',
    {
      preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'operator')],
      handler: async (request, reply) => {
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        const { id, droneId } = request.params;
        if (!z.string().uuid().safeParse(droneId).success) {
          return reply.code(400).send({ message: 'Provide a valid droneId.' });
        }
        const actor = { kind: 'participant' as const, id: authorization.participant.id };
        const csi = getCsi?.();
        if (csi) {
          const removed = await csi.detachDroneFromIncident(id, droneId, actor);
          if (!removed) return reply.code(404).send({ message: 'Drone is not attached.' });
          return { attached: false, droneId };
        }
        const assignment = await prisma.incidentDrone.findUnique({
          where: { incidentId_droneId: { incidentId: id, droneId } },
        });
        if (!assignment || assignment.detachedAt !== null) {
          return reply.code(404).send({ message: 'Drone is not attached.' });
        }
        const now = Date.now();
        await prisma.incidentDrone.update({
          where: { incidentId_droneId: { incidentId: id, droneId } },
          data: { detachedAt: BigInt(now) },
        });
        await eventStore.append(id, 'drone.removed', actor, now, { droneId });
        return { attached: false, droneId };
      },
    },
  );

  app.get<{ Params: { id: string } }>('/api/incidents/:id/events', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      if (!request.incidentSession) {
        return reply.code(401).send({ message: 'Incident session required.' });
      }
      const viewer = request.incidentSession.participant.id;
      const query = request.query as { feed?: string; before?: string; limit?: string };
      if (query.feed !== undefined) {
        // A page of feed history, newest first, before `before` (exclusive).
        const before = query.before !== undefined ? Number(query.before) : undefined;
        const limit = Math.min(200, Math.max(1, Number(query.limit ?? 100) || 100));
        if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
          return reply.code(400).send({ message: 'before must be a seq.' });
        }
        const page = await eventStore.list(request.params.id, {
          limit,
          newestFirst: true,
          types: [...FEED_EVENT_TYPES],
          ...(before !== undefined ? { beforeSeq: before } : {}),
        });
        const oldest = page.at(-1)?.seq;
        return {
          events: page.filter((event) => eventVisibleTo(event, viewer)).reverse(),
          nextBefore: page.length === limit && oldest !== undefined && oldest > 1 ? oldest : null,
          serverTime: Date.now(),
        };
      }
      const events = (await eventStore.list(request.params.id, { limit: 1000 })).filter((event) =>
        eventVisibleTo(event, viewer),
      );
      return { events, serverTime: Date.now() };
    },
  });

  // The drone team's queue (owner, commander, console operator). Field participants
  // follow their own requests in the feed, not the whole queue.
  app.get<{ Params: { id: string } }>('/api/incidents/:id/drone-requests', {
    preHandler: [
      requireIncidentSession('id', prisma),
      requireRole('owner', 'commander', 'operator'),
    ],
    handler: async (request) => {
      const events = await eventStore.list(request.params.id, {
        limit: 5_000,
        types: ['drone_request.created', 'drone_request.updated'],
      });
      const latest = new Map<string, DroneRequest>();
      for (const event of events) {
        if (event.type === 'drone_request.created' || event.type === 'drone_request.updated') {
          latest.set(event.payload.id, event.payload);
        }
      }
      return {
        queue: droneRequestQueue([...latest.values()]),
        requests: [...latest.values()].sort(
          (left, right) => right.timestamps.createdAt - left.timestamps.createdAt,
        ),
        serverTime: Date.now(),
      };
    },
  });

  app.get<{ Params: { id: string } }>('/api/incidents/:id/realtime-stats', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'operator')],
    handler: async (request, reply) => {
      if (!request.incidentSession) {
        return reply.code(401).send({ message: 'Incident session required.' });
      }
      return {
        sockets: getScheduler?.()?.getIncidentStats(request.params.id) ?? [],
        serverTime: Date.now(),
      };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/drones/stream/start', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'operator')],
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const parsed = startDroneStreamBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ message: 'Provide valid drone stream options.' });
      }

      const { id } = request.params;
      const droneId = parsed.data.droneId ?? randomUUID();
      const name = parsed.data.name ?? 'UAV 02';
      const model = parsed.data.model ?? 'Simulator Matrice';
      const { fps, frameBytes } = parsed.data;
      const now = Date.now();
      const actor = { kind: 'participant' as const, id: authorization.participant.id };

      const existingAssignment = await prisma.incidentDrone.findUnique({
        where: { incidentId_droneId: { incidentId: id, droneId } },
      });

      await prisma.$transaction(async (tx) => {
        await tx.drone.upsert({
          where: { id: droneId },
          create: {
            id: droneId,
            name,
            model,
            source: 'simulator',
            capabilities: ['video', 'telemetry'],
            status: 'airborne',
            lastTelemetryAt: BigInt(now),
          },
          update: {
            name,
            model,
            status: 'airborne',
            lastTelemetryAt: BigInt(now),
          },
        });
        await tx.incidentDrone.upsert({
          where: { incidentId_droneId: { incidentId: id, droneId } },
          create: { incidentId: id, droneId, attachedAt: BigInt(now) },
          update: { detachedAt: null },
        });
      });

      if (!existingAssignment || existingAssignment.detachedAt !== null) {
        await eventStore.append(id, 'drone.registered', actor, now, {
          id: droneId,
          name,
          model,
          source: 'simulator',
          capabilities: ['video', 'telemetry'],
          status: 'airborne',
          lastTelemetryAt: now,
        });
      }
      await eventStore.append(id, 'drone.stream.state', actor, now, {
        droneId,
        state: 'live',
      });

      stopIncidentStreams(id, droneId);

      let frameCounter = 0;
      const pushFrame = () => {
        const scheduler = getScheduler?.();
        if (!scheduler) return;
        frameCounter += 1;
        const capturedAt = Date.now();
        scheduler.enqueueVideoFrame(id, {
          droneId,
          capturedAt,
          frameId: `${droneId}:${frameCounter}`,
          data: buildSyntheticVideoFrameData(`${name} #${frameCounter}`, frameBytes),
          thumbnailData: buildSyntheticVideoFrameData(`${name} thumb #${frameCounter}`, 240),
          width: 320,
          height: 180,
        });
      };

      pushFrame();
      const intervalMs = Math.max(100, Math.round(1_000 / fps));
      const timer = setInterval(pushFrame, intervalMs);
      activeDroneStreams.set(`${id}:${droneId}`, timer);

      return { droneId, name, fps, frameBytes, started: true };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/drones/stream/stop', {
    preHandler: [requireIncidentSession('id', prisma), requireRole('owner', 'operator')],
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const parsed = stopDroneStreamBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ message: 'Provide a valid droneId.' });
      }
      const { id } = request.params;
      stopIncidentStreams(id, parsed.data.droneId);
      return { stopped: true };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/join-metric', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const { id } = request.params;
      const parsed = joinMetricBodySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ message: 'Provide a valid join time.' });
      const now = Date.now();
      await eventStore.append(
        id,
        'participant.updated',
        { kind: 'participant', id: authorization.participant.id },
        now,
        { participantId: authorization.participant.id, joinMs: parsed.data.joinMs },
      );
      return { recorded: true };
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/positions', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const { id } = request.params;
      const parsed = positionBodySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ message: 'Provide valid location data.' });
      const now = Date.now();
      const result = await recordPosition(prisma, eventStore, {
        incidentId: id,
        subjectKind: 'participant',
        subjectId: authorization.participant.id,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        ...(parsed.data.accuracyM !== undefined ? { accuracy: parsed.data.accuracyM } : {}),
        source: parsed.data.source,
        capturedAt: parsed.data.capturedAt,
        receivedAt: now,
        actor: { kind: 'participant', id: authorization.participant.id },
        occurredAt: now,
        logger: request.log,
      });
      return { sampleId: result.sampleId, recorded: true };
    },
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

  app.get<{ Params: { id: string; siteId: string } }>('/api/incidents/:id/sites/:siteId', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const { siteId } = request.params;
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      if (authorization.incident.siteId !== siteId) {
        return reply.code(404).send({ message: 'Site not found for this incident.' });
      }
      const site = getSite(siteId);
      if (!site) return reply.code(404).send({ message: 'Site not found.' });
      return reply.type('application/geo+json').send(site);
    },
  });

  app.post<{ Params: { id: string } }>('/api/incidents/:id/snapshots', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      if (authorization.incident.status === 'ended') {
        return reply.code(410).send({ message: 'This incident has ended.' });
      }
      const parsed = shareSnapshotBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ message: 'Enter a valid snapshot.' });
      }
      try {
        const saved = await shareSnapshot({
          prisma,
          eventStore,
          uploadDir: config.UPLOAD_DIR,
          incidentId: authorization.incident.id,
          participantId: authorization.participant.id,
          body: parsed.data,
        });
        return reply.code(201).send(saved);
      } catch (error) {
        request.log.error({ err: error }, 'snapshot share failed');
        return reply.code(400).send({ message: 'Could not store this snapshot.' });
      }
    },
  });
}

async function findIncident(prisma: PrismaClient, id: string): Promise<IncidentRow | null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  return prisma.incident.findUnique({ where: { id } });
}

async function resolveStoredMediaPath(
  uploadDir: string,
  storedPath: string,
): Promise<{ path: string; size: number } | null> {
  const relativePath = storedPath.replace(/^\/+/, '');
  if (
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    /^[a-z][a-z\d+.-]*:/i.test(storedPath) ||
    relativePath.includes('\\') ||
    relativePath.split('/').some((segment) => segment === '..' || segment === '.')
  ) {
    return null;
  }

  try {
    const root = await realpath(resolve(uploadDir));
    const candidate = resolve(root, relativePath);
    if (!candidate.startsWith(`${root}${sep}`)) return null;
    const filePath = await realpath(candidate);
    if (!filePath.startsWith(`${root}${sep}`)) return null;
    const fileInfo = await stat(filePath);
    if (!fileInfo.isFile()) return null;
    return { path: filePath, size: fileInfo.size };
  } catch (error) {
    if (isFileSystemError(error, 'ENOENT') || isFileSystemError(error, 'ENOTDIR')) return null;
    throw error;
  }
}

function isFileSystemError(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
