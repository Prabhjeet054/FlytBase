import { createHash } from 'node:crypto';
import type { Participant, Incident, PrismaClient } from '@prisma/client';
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { participantRoleSchema, type ParticipantRole } from '@lir/shared';

const incidentSessionCookie = 'incident_session';
const WRITE_LIMIT = 30;
const WRITE_WINDOW_MS = 60_000;

declare module 'fastify' {
  interface FastifyRequest {
    incidentSession: {
      participant: Participant;
      incident: Incident;
      sessionId: string;
    } | null;
  }
}

export function extractIncidentSessionToken(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  const bearerToken =
    typeof authorization === 'string'
      ? /^Bearer ([A-Za-z0-9_-]+)$/i.exec(authorization)?.[1]
      : null;
  if (bearerToken) return bearerToken;

  return (
    request.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${incidentSessionCookie}=`))
      ?.slice(incidentSessionCookie.length + 1) ?? null
  );
}

export async function findSessionByToken(prisma: PrismaClient, token: string) {
  return prisma.session.findFirst({
    where: {
      tokenHash: createHash('sha256').update(token).digest('hex'),
    },
    include: { participant: true, incident: true },
  });
}

export async function findSessionFromRequest(request: FastifyRequest, prisma: PrismaClient) {
  const token = extractIncidentSessionToken(request);
  return token ? findSessionByToken(prisma, token) : null;
}

export async function resolveIncidentSession(
  request: FastifyRequest,
  incidentIdParam: string,
  prisma: PrismaClient,
): Promise<
  | { authorization: AuthenticatedIncidentSession }
  | { statusCode: 401 | 403 | 404 | 410; message: string }
> {
  const params = request.params as Record<string, unknown>;
  const incidentId = params[incidentIdParam];
  if (typeof incidentId !== 'string' || !isUuid(incidentId)) {
    return { statusCode: 404, message: 'Incident not found.' };
  }

  const session = await findSessionFromRequest(request, prisma);
  if (!session) {
    return { statusCode: 401, message: 'Incident participant authentication required.' };
  }
  if (session.incident.status !== 'active') {
    return { statusCode: 410, message: 'This incident has ended.' };
  }
  if (session.revokedAt !== null || session.participant.leftAt !== null) {
    return { statusCode: 401, message: 'Incident participant authentication required.' };
  }
  if (session.incidentId !== incidentId) {
    return { statusCode: 403, message: 'This session cannot access another incident.' };
  }

  return {
    authorization: {
      participant: session.participant,
      incident: session.incident,
      sessionId: session.id,
    },
  };
}

export function requireIncidentSession(
  incidentIdParam: string,
  prisma: PrismaClient,
): preHandlerHookHandler {
  return async (request, reply) => {
    request.incidentSession = null;
    const result = await resolveIncidentSession(request, incidentIdParam, prisma);
    if ('statusCode' in result) {
      return reply.code(result.statusCode).send({ message: result.message });
    }

    request.incidentSession = result.authorization;
    if (isWriteMethod(request.method)) {
      const attempts = await recordIncidentWriteAttempt(
        prisma,
        result.authorization.sessionId,
        Date.now(),
      );
      if (attempts > WRITE_LIMIT) {
        reply.header('retry-after', '60');
        return reply.code(429).send({ message: 'Too many incident updates. Try again shortly.' });
      }
    }
  };
}

export function requireRole(...roles: ParticipantRole[]): preHandlerHookHandler {
  if (roles.length === 0 || roles.some((role) => !participantRoleSchema.safeParse(role).success)) {
    throw new TypeError('requireRole needs at least one valid participant role.');
  }
  const allowedRoles = new Set(roles);

  return async (request, reply) => {
    const participant = request.incidentSession?.participant;
    if (!participant) return unauthorized(reply);
    const role = participantRoleSchema.safeParse(participant.role);
    if (!role.success || !allowedRoles.has(role.data)) {
      return reply
        .code(403)
        .send({ message: 'This action is not allowed for your incident role.' });
    }
  };
}

function unauthorized(reply: FastifyReply) {
  return reply.code(401).send({ message: 'Incident participant authentication required.' });
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isWriteMethod(method: string): boolean {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
}

async function recordIncidentWriteAttempt(
  prisma: PrismaClient,
  sessionId: string,
  now: number,
): Promise<number> {
  const nowMs = BigInt(now);
  const windowStart = BigInt(now - WRITE_WINDOW_MS);
  const rows = await prisma.$queryRaw<Array<{ attempts: number }>>`
    INSERT INTO "IncidentWriteRateLimit" ("sessionId", "windowStartedAt", "attempts")
    VALUES (${sessionId}::uuid, ${nowMs}, 1)
    ON CONFLICT ("sessionId") DO UPDATE SET
      "windowStartedAt" = CASE
        WHEN "IncidentWriteRateLimit"."windowStartedAt" <= ${windowStart}
          THEN ${nowMs}
        ELSE "IncidentWriteRateLimit"."windowStartedAt"
      END,
      "attempts" = CASE
        WHEN "IncidentWriteRateLimit"."windowStartedAt" <= ${windowStart}
          THEN 1
        ELSE "IncidentWriteRateLimit"."attempts" + 1
      END
    RETURNING "attempts"
  `;
  const attempts = rows[0]?.attempts;
  if (typeof attempts !== 'number') {
    throw new Error('Failed to record incident write rate limit.');
  }
  return attempts;
}

export type AuthenticatedIncidentSession = {
  participant: Participant;
  incident: Incident;
  sessionId: string;
};
