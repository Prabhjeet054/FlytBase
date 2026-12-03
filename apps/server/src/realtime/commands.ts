import {
  AnnotationRejected,
  buildAnnotationEvent,
  checkAnnotationRemoval,
} from '../annotations/annotationCommand.js';
import { randomUUID } from 'node:crypto';
import {
  URGENT_MAX_CHARS,
  audienceLabel,
  isDroneTeamRole,
  isUrgentOrder,
  messageIsFor,
  parseGroupId,
  parseMentions,
  requestIsActive,
  requestTargetLabel,
  resolveRecipients,
  socketCommandSchema,
  suggestDrone,
  unacknowledged,
  type DroneRequest,
  type IncidentEventType,
  type SocketCommand,
  type SocketCommandOf,
  type SocketCommandReply,
} from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { Socket } from 'socket.io';
import { EventRejected } from '../events/errors.js';
import type { EventStore } from '../events/eventStore.js';
import { recordPosition, type RecordedPosition } from '../positions/recordPosition.js';
import type { IncidentProjectionManager } from './projections.js';

export class DuplicateClientCommandError extends Error {
  constructor(
    readonly incidentId: string,
    readonly seq: number,
  ) {
    super('Duplicate client command');
    this.name = 'DuplicateClientCommandError';
  }
}

class CommandRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CommandRejectedError';
  }
}

export interface SocketCommandDeps {
  prisma: PrismaClient;
  eventStore: EventStore;
  projections: IncidentProjectionManager;
  logger: FastifyBaseLogger;
  /** Push a participant sample to everyone else live, even when the log thins it out. */
  onLivePosition?: (
    incidentId: string,
    live: Extract<RecordedPosition['live'], { participantId: string }>,
    fromSocketId: string,
  ) => void;
}

export async function handleSocketCommand(
  deps: SocketCommandDeps,
  socket: Socket,
  rawPayload: unknown,
  ack?: (reply: SocketCommandReply) => void,
): Promise<void> {
  const incidentId = socket.data.incidentId;
  const participantId = socket.data.participantId;
  const role = socket.data.role;
  const rawClientId =
    typeof rawPayload === 'object' &&
    rawPayload !== null &&
    'clientId' in rawPayload &&
    typeof rawPayload.clientId === 'string'
      ? rawPayload.clientId
      : '';

  const replySuccess = (clientId: string, seq: number) => {
    const response: SocketCommandReply = { ok: true, clientId, seq };
    ack?.(response);
    socket.emit('command.ack', { clientId, seq });
  };

  const replyError = (clientId: string, code: string, message: string) => {
    const response: SocketCommandReply = { ok: false, clientId, code, message };
    ack?.(response);
    if (clientId) {
      socket.emit('command.error', { clientId, code, message });
    }
  };

  if (typeof incidentId !== 'string' || typeof participantId !== 'string') {
    replyError(rawClientId, 'unauthorized', 'Incident session authentication required.');
    return;
  }

  const parsed = socketCommandSchema.safeParse(rawPayload);
  if (!parsed.success) {
    replyError(rawClientId, 'invalid_payload', 'Invalid command payload.');
    return;
  }
  const command = parsed.data;

  try {
    if (typeof deps.prisma.clientCommand?.findUnique === 'function') {
      const existing = await deps.prisma.clientCommand.findUnique({
        where: { clientId: command.clientId },
      });
      if (existing) {
        if (existing.incidentId !== incidentId) {
          replyError(command.clientId, 'forbidden', 'Command belongs to another incident.');
          return;
        }
        replySuccess(command.clientId, existing.seq);
        return;
      }
    }

    const now = Date.now();
    if (command.type === 'position.sample') {
      const seq = await handlePositionSample(deps, socket, command, incidentId, participantId, now);
      replySuccess(command.clientId, seq);
      return;
    }
    const { eventType, payload } = await mapCommandToEvent(deps, {
      command,
      incidentId,
      participantId,
      role: typeof role === 'string' ? role : 'field',
      now,
    });

    const appended = await deps.eventStore.appendAnd(
      incidentId,
      eventType,
      { kind: 'participant', id: participantId },
      command.occurredAt ?? now,
      payload,
      async (tx, event) => {
        if (typeof tx.clientCommand?.findUnique === 'function') {
          const dup = await tx.clientCommand.findUnique({
            where: { clientId: command.clientId },
          });
          if (dup) {
            throw new DuplicateClientCommandError(dup.incidentId, dup.seq);
          }
          await tx.clientCommand.create({
            data: {
              incidentId,
              clientId: command.clientId,
              seq: event.seq,
              type: command.type,
              createdAt: BigInt(event.recordedAt),
            },
          });
        }
      },
    );

    replySuccess(command.clientId, appended.seq);
  } catch (error) {
    if (error instanceof DuplicateClientCommandError) {
      if (error.incidentId !== incidentId) {
        replyError(command.clientId, 'forbidden', 'Command belongs to another incident.');
        return;
      }
      replySuccess(command.clientId, error.seq);
      return;
    }
    if (
      isClientIdUniqueViolation(error) &&
      typeof deps.prisma.clientCommand?.findUnique === 'function'
    ) {
      const existing = await deps.prisma.clientCommand.findUnique({
        where: { clientId: command.clientId },
      });
      if (existing && existing.incidentId === incidentId) {
        replySuccess(command.clientId, existing.seq);
        return;
      }
    }
    if (error instanceof CommandRejectedError || error instanceof EventRejected) {
      replyError(command.clientId, error.code, error.message);
      return;
    }
    deps.logger.error(
      { err: error, incidentId, clientId: command.clientId },
      'socket command failed',
    );
    replyError(command.clientId, 'internal_error', 'Could not process command.');
  }
}

async function mapCommandToEvent(
  deps: SocketCommandDeps,
  input: {
    command: SocketCommand;
    incidentId: string;
    participantId: string;
    role: string;
    now: number;
  },
): Promise<{ eventType: IncidentEventType; payload: unknown }> {
  const { command, incidentId, participantId, role, now } = input;

  switch (command.type) {
    case 'message.send': {
      const state = await deps.projections.getOrLoad(incidentId);
      const { audience } = command.payload;
      if (
        audience.type === 'direct' &&
        audience.participantIds.some((id) => !state.participants[id])
      ) {
        throw new CommandRejectedError('not_found', 'That person is not in this incident.');
      }
      if (audience.type === 'area' && !state.annotations[audience.annotationId]) {
        throw new CommandRejectedError('not_found', 'That zone does not exist.');
      }
      if (audience.type === 'group') {
        const group = parseGroupId(audience.groupId);
        if (group.kind === 'custom' && !state.groups[group.value]) {
          throw new CommandRejectedError('not_found', 'That group does not exist.');
        }
      }
      const tag = command.payload.tag;
      const isMayday = tag === 'mayday';
      if (isMayday) {
        // Nearby people need a location; without one it still reaches command.
        const located =
          command.payload.context?.lat !== undefined && command.payload.context.lng !== undefined;
        if (!(audience.type === 'radius' && located) && audience.type !== 'command') {
          throw new CommandRejectedError(
            'invalid',
            'A MAYDAY goes to command and, with a location, people nearby.',
          );
        }
      }
      if (tag === 'quick_reply') {
        const original = command.payload.replyTo
          ? state.messages[command.payload.replyTo]
          : undefined;
        if (!original || !messageIsFor(state, original, participantId)) {
          throw new CommandRejectedError('not_found', 'That message does not exist.');
        }
      }
      if (command.payload.priority === 'urgent') {
        const role = state.participants[participantId]?.role;
        // Orders that must be acknowledged come from command; anyone may raise a
        // MAYDAY or an urgent-lite call for help (no takeover, no ack).
        if (command.payload.requiresAck && !isMayday && role !== 'owner' && role !== 'commander') {
          throw new CommandRejectedError('forbidden', 'Only command can send urgent orders.');
        }
        if (command.payload.body.length > URGENT_MAX_CHARS) {
          throw new CommandRejectedError(
            'invalid',
            `Urgent orders are at most ${URGENT_MAX_CHARS} characters.`,
          );
        }
      }
      // Membership is fixed now and recorded, so review knows exactly who it
      // reached; an urgent order to everyone records who it must reach too.
      let recipients =
        audience.type === 'all' && command.payload.priority === 'urgent'
          ? Object.values(state.participants)
              .filter(
                (participant) =>
                  participant.id !== participantId && participant.leftAt === undefined,
              )
              .map((participant) => participant.id)
              .sort()
          : resolveRecipients(state, audience, participantId);
      if (isMayday) {
        // Command always hears a MAYDAY, wherever they are.
        const commandIds = resolveRecipients(state, { type: 'command' }, participantId) ?? [];
        recipients = [...new Set([...(recipients ?? []), ...commandIds])].sort();
      }
      const mentions = parseMentions(command.payload.body, state.participants).filter(
        (id) => id !== participantId && (!recipients || recipients.includes(id)),
      );
      return {
        eventType: 'message.sent',
        payload: {
          ...command.payload,
          id: command.payload.id ?? randomUUID(),
          incidentId,
          from: participantId,
          clientId: command.clientId,
          createdAt: command.occurredAt ?? now,
          ...(recipients ? { recipients } : {}),
          audienceLabel: audienceLabel(state, audience),
          ...(mentions.length ? { mentions } : {}),
        },
      };
    }

    case 'message.resend': {
      const state = await deps.projections.getOrLoad(incidentId);
      const message = state.messages[command.payload.messageId];
      if (!message || !isUrgentOrder(message)) {
        throw new CommandRejectedError('not_found', 'That urgent order does not exist.');
      }
      const role = state.participants[participantId]?.role;
      if (message.from !== participantId && role !== 'owner' && role !== 'commander') {
        throw new CommandRejectedError('forbidden', 'Only command can resend an urgent order.');
      }
      const pending = unacknowledged(state, message);
      const targets = command.payload.participantIds
        ? command.payload.participantIds.filter((id) => pending.includes(id))
        : pending;
      if (targets.length === 0) {
        throw new CommandRejectedError('invalid', 'Everyone has already acknowledged.');
      }
      return {
        eventType: 'message.escalated',
        payload: {
          messageId: message.id,
          participantIds: targets,
          escalatedAt: now,
          by: participantId,
        },
      };
    }

    case 'group.create': {
      const state = await deps.projections.getOrLoad(incidentId);
      const members = [...new Set([participantId, ...command.payload.memberIds])];
      if (members.some((id) => !state.participants[id])) {
        throw new CommandRejectedError(
          'not_found',
          'Everyone in a group must be in this incident.',
        );
      }
      return {
        eventType: 'group.created',
        payload: {
          groupId: command.payload.groupId ?? randomUUID(),
          name: command.payload.name,
          memberIds: members,
          createdBy: participantId,
          createdAt: command.occurredAt ?? now,
        },
      };
    }

    case 'annotation.submit': {
      const projection = await deps.projections.getOrLoad(incidentId);
      try {
        return buildAnnotationEvent({
          annotations: projection.annotations,
          role,
          participantId,
          incidentId,
          payload: command.payload,
          now: command.occurredAt ?? now,
        });
      } catch (error) {
        if (error instanceof AnnotationRejected) {
          throw new CommandRejectedError(error.code, error.message);
        }
        throw error;
      }
    }

    case 'annotation.remove': {
      const projection = await deps.projections.getOrLoad(incidentId);
      try {
        checkAnnotationRemoval({
          annotations: projection.annotations,
          role,
          participantId,
          annotationId: command.payload.annotationId,
        });
      } catch (error) {
        if (error instanceof AnnotationRejected) {
          throw new CommandRejectedError(error.code, error.message);
        }
        throw error;
      }
      return {
        eventType: 'annotation.removed',
        payload: {
          annotationId: command.payload.annotationId,
          removedAt: command.occurredAt ?? now,
        },
      };
    }

    case 'position.sample': {
      throw new CommandRejectedError('invalid_payload', 'Position samples use their own path.');
    }

    case 'receipt.update': {
      const state = await deps.projections.getOrLoad(incidentId);
      const message = state.messages[command.payload.messageId];
      let visibleTo: string[] | undefined;
      if (message && message.audience.type !== 'all') {
        visibleTo = [message.from, ...(message.recipients ?? [])];
        if (!visibleTo.includes(participantId)) {
          throw new CommandRejectedError('not_found', 'That message was not sent to you.');
        }
      }
      return {
        eventType: 'receipt.updated',
        payload: {
          ...command.payload,
          participantId,
          ...(visibleTo ? { visibleTo } : {}),
        },
      };
    }

    case 'drone_request.submit': {
      const state = await deps.projections.getOrLoad(incidentId);
      const { target } = command.payload;
      if ('annotationId' in target && !state.annotations[target.annotationId]) {
        throw new CommandRejectedError('not_found', 'That place is no longer on the map.');
      }
      if ('participantId' in target && !state.participants[target.participantId]) {
        throw new CommandRejectedError('not_found', 'That person is not in this incident.');
      }
      if (
        'team' in target &&
        !Object.values(state.participants).some((person) => person.team === target.team)
      ) {
        throw new CommandRejectedError('not_found', 'Nobody is on that team.');
      }
      // The system picks the drone (§6.5): the requester never has to choose.
      const suggestion = suggestDrone(state, target, now);
      const request: DroneRequest = {
        id: command.payload.id ?? randomUUID(),
        kind: command.payload.kind,
        target,
        note: command.payload.note,
        status: 'open',
        requestedBy: participantId,
        timestamps: { createdAt: command.occurredAt ?? now },
        urgency: command.payload.urgency ?? 'normal',
        suggestionReason: suggestion.reason,
        ...(suggestion.droneId ? { suggestedDroneId: suggestion.droneId } : {}),
        ...(command.payload.sourceMediaId ? { sourceMediaId: command.payload.sourceMediaId } : {}),
      };
      request.targetLabel = command.payload.targetLabel ?? requestTargetLabel(state, request);
      return { eventType: 'drone_request.created', payload: request };
    }

    case 'drone_request.update': {
      if (!isDroneTeamRole(role)) {
        throw new CommandRejectedError('forbidden', 'Only the drone team answers drone requests.');
      }
      const state = await deps.projections.getOrLoad(incidentId);
      const current = state.droneRequests[command.payload.requestId];
      if (!current) throw new CommandRejectedError('not_found', 'That request does not exist.');
      const next: DroneRequest = {
        ...current,
        handledBy: participantId,
        timestamps: { ...current.timestamps, updatedAt: now },
      };
      const { payload } = command;
      if (payload.action === 'accept') {
        if (current.status !== 'open')
          throw new CommandRejectedError('invalid', 'This request was already answered.');
        const droneId = payload.droneId ?? current.suggestedDroneId;
        const drone = droneId ? state.drones[droneId] : undefined;
        if (!drone?.attached)
          throw new CommandRejectedError('invalid', 'Choose a drone attached to this incident.');
        next.status = 'accepted';
        next.assignedDroneId = drone.id;
        next.timestamps.acceptedAt = now;
      } else if (payload.action === 'decline') {
        if (!requestIsActive(current))
          throw new CommandRejectedError('invalid', 'This request is already closed.');
        next.status = 'declined';
        next.declineReason = payload.reason;
        next.timestamps.declinedAt = now;
      } else {
        if (current.status !== 'accepted' && current.status !== 'in_progress') {
          throw new CommandRejectedError('invalid', 'Accept the request before marking it done.');
        }
        next.status = 'done';
        next.timestamps.completedAt = now;
      }
      return { eventType: 'drone_request.updated', payload: next };
    }

    case 'live_share.start': {
      const state = await deps.projections.getOrLoad(incidentId);
      const request = command.payload.requestId
        ? state.liveShareRequests[command.payload.requestId]
        : undefined;
      if (command.payload.requestId && (!request || request.participantId !== participantId)) {
        throw new CommandRejectedError('not_found', 'That live view request is not for you.');
      }
      return {
        eventType: 'live_share.started',
        payload: {
          shareId: command.payload.shareId ?? randomUUID(),
          participantId,
          ...(command.payload.url !== undefined ? { url: command.payload.url } : {}),
          ...(command.payload.source !== undefined ? { source: command.payload.source } : {}),
          ...(command.payload.requestId !== undefined
            ? { requestId: command.payload.requestId }
            : {}),
        },
      };
    }

    case 'live_share.stop': {
      const state = await deps.projections.getOrLoad(incidentId);
      const share = state.liveShares[command.payload.shareId];
      if (
        share &&
        share.participantId !== participantId &&
        role !== 'owner' &&
        role !== 'commander'
      ) {
        throw new CommandRejectedError(
          'forbidden',
          'Only the sharer or command can stop this live view.',
        );
      }
      return {
        eventType: 'live_share.stopped',
        payload: {
          shareId: command.payload.shareId,
          stoppedAt: command.occurredAt ?? now,
          ...(command.payload.reason !== undefined ? { reason: command.payload.reason } : {}),
        },
      };
    }

    case 'live_share.request': {
      if (role !== 'owner' && role !== 'commander') {
        throw new CommandRejectedError('forbidden', 'Only command can ask for a live view.');
      }
      const state = await deps.projections.getOrLoad(incidentId);
      if (!state.participants[command.payload.participantId]) {
        throw new CommandRejectedError('not_found', 'That person is not in this incident.');
      }
      return {
        eventType: 'live_share.requested',
        payload: {
          requestId: command.payload.requestId ?? randomUUID(),
          participantId: command.payload.participantId,
          requestedBy: participantId,
          requestedAt: command.occurredAt ?? now,
        },
      };
    }

    case 'live_share.decline': {
      const state = await deps.projections.getOrLoad(incidentId);
      const request = state.liveShareRequests[command.payload.requestId];
      if (!request || request.participantId !== participantId) {
        throw new CommandRejectedError('not_found', 'That live view request is not for you.');
      }
      return {
        eventType: 'live_share.declined',
        payload: { requestId: command.payload.requestId, declinedAt: command.occurredAt ?? now },
      };
    }

    case 'bookmark.add': {
      return {
        eventType: 'bookmark.added',
        payload: {
          bookmarkId: command.payload.bookmarkId ?? randomUUID(),
          timelineAt: command.payload.timelineAt,
          ...(command.payload.note !== undefined ? { note: command.payload.note } : {}),
          createdBy: participantId,
        },
      };
    }
  }
}

/**
 * Store the raw sample, log a thinned position.sampled event, and push the sample
 * to everyone else on P2 (coalesced per participant by the scheduler).
 * Returns the seq to acknowledge: the new event, or the latest seq when thinned out.
 */
async function handlePositionSample(
  deps: SocketCommandDeps,
  socket: Socket,
  command: SocketCommandOf<'position.sample'>,
  incidentId: string,
  participantId: string,
  now: number,
): Promise<number> {
  const payload = command.payload;
  const recorded = await recordPosition(deps.prisma, deps.eventStore, {
    incidentId,
    subjectKind: 'participant',
    subjectId: participantId,
    lat: payload.lat,
    lng: payload.lng,
    ...(payload.accuracyM !== undefined ? { accuracy: payload.accuracyM } : {}),
    ...(payload.headingDeg !== undefined ? { heading: payload.headingDeg } : {}),
    ...(payload.speedMps !== undefined ? { speed: payload.speedMps } : {}),
    source: payload.source ?? 'gps',
    capturedAt: payload.capturedAt,
    receivedAt: now,
    queued: payload.queued ?? false,
    actor: { kind: 'participant', id: participantId },
    occurredAt: command.occurredAt ?? now,
    logger: deps.logger,
  });
  if (!payload.queued && 'participantId' in recorded.live) {
    deps.onLivePosition?.(incidentId, recorded.live, socket.id);
  }
  const seq = recorded.event?.seq ?? (await deps.projections.getOrLoad(incidentId)).lastSeq;
  if (typeof deps.prisma.clientCommand?.create === 'function') {
    await deps.prisma.clientCommand
      .create({
        data: {
          incidentId,
          clientId: command.clientId,
          seq,
          type: command.type,
          createdAt: BigInt(now),
        },
      })
      .catch((error: unknown) => {
        if (!isClientIdUniqueViolation(error)) throw error;
      });
  }
  return seq;
}

function isClientIdUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}
