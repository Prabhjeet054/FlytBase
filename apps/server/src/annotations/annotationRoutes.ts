import type { PrismaClient } from '@prisma/client';
import { annotationSubmitCommandPayloadSchema } from '@lir/shared';
import type { FastifyInstance } from 'fastify';
import { requireIncidentSession } from '../auth/incidentSession.js';
import { EventRejected } from '../events/errors.js';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import {
  AnnotationRejected,
  buildAnnotationEvent,
  checkAnnotationRemoval,
} from './annotationCommand.js';

const STATUS_BY_CODE: Record<AnnotationRejected['code'], number> = {
  forbidden: 403,
  not_found: 404,
  invalid_payload: 400,
  conflict: 409,
};

/**
 * REST twin of the annotation socket commands. Same rule (annotationCommand.ts),
 * so a refused no-go zone is a 403 here and a `forbidden` command rejection there.
 */
export function registerAnnotationRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  eventStore: EventStore,
  projections: IncidentProjectionManager,
): void {
  app.post<{ Params: { id: string } }>('/api/incidents/:id/annotations', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      const parsed = annotationSubmitCommandPayloadSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ message: 'Provide a valid annotation.' });
      }
      const { id } = request.params;
      const participant = authorization.participant;
      const now = Date.now();
      try {
        const projection = await projections.getOrLoad(id);
        const built = buildAnnotationEvent({
          annotations: projection.annotations,
          role: participant.role,
          participantId: participant.id,
          incidentId: id,
          payload: parsed.data,
          now,
        });
        const event = await eventStore.append(
          id,
          built.eventType,
          { kind: 'participant', id: participant.id },
          now,
          built.payload,
        );
        return reply.code(201).send({ annotation: built.payload, seq: event.seq });
      } catch (error) {
        if (error instanceof AnnotationRejected) {
          return reply.code(STATUS_BY_CODE[error.code]).send({ message: error.message, code: error.code });
        }
        if (error instanceof EventRejected) {
          return reply.code(409).send({ message: error.message });
        }
        throw error;
      }
    },
  });

  app.delete<{ Params: { id: string; annotationId: string } }>(
    '/api/incidents/:id/annotations/:annotationId',
    {
      preHandler: requireIncidentSession('id', prisma),
      handler: async (request, reply) => {
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        const { id, annotationId } = request.params;
        const participant = authorization.participant;
        const now = Date.now();
        try {
          const projection = await projections.getOrLoad(id);
          checkAnnotationRemoval({
            annotations: projection.annotations,
            role: participant.role,
            participantId: participant.id,
            annotationId,
          });
          await eventStore.append(
            id,
            'annotation.removed',
            { kind: 'participant', id: participant.id },
            now,
            { annotationId, removedAt: now },
          );
          return { removed: true };
        } catch (error) {
          if (error instanceof AnnotationRejected) {
            return reply.code(STATUS_BY_CODE[error.code]).send({ message: error.message, code: error.code });
          }
          if (error instanceof EventRejected) {
            return reply.code(409).send({ message: error.message });
          }
          throw error;
        }
      },
    },
  );
}
