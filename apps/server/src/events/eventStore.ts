import { EventEmitter } from 'node:events';
import { Prisma, type PrismaClient } from '@prisma/client';
import { ZodError } from 'zod';
import {
  actorSchema,
  incidentEventSchema,
  participantRoleSchema,
  type Actor,
  type IncidentEvent,
  type IncidentEventType,
  type ParticipantRole,
} from '@lir/shared';
import { EventRejected } from './errors.js';
import { eventHash } from './hash.js';
import { isIncidentEventType, payloadSchemaFor } from './payloads.js';
import { canAppend } from './policy.js';
import { verifyChainRows, type ChainVerification } from './verifyChain.js';

export type EventListQuery = {
  afterSeq?: number;
  /** Only events before this seq (for paging back through history). */
  beforeSeq?: number;
  /** Newest first, so `limit` takes the latest events. */
  newestFirst?: boolean;
  limit: number;
  types?: IncidentEventType[];
  from?: number;
  to?: number;
};

type AppendedEvents = {
  appended: [IncidentEvent];
};

const SERIALIZABLE_ATTEMPTS = 64;

export class EventStore {
  readonly emitter = new EventEmitter<AppendedEvents>();

  constructor(private readonly prisma: PrismaClient) {
    this.emitter.setMaxListeners(50);
  }

  async append(
    incidentId: string,
    type: IncidentEventType,
    actor: Actor,
    occurredAt: number,
    payload: unknown,
  ): Promise<IncidentEvent> {
    return this.appendAnd(incidentId, type, actor, occurredAt, payload);
  }

  async appendAnd(
    incidentId: string,
    type: IncidentEventType,
    actor: Actor,
    occurredAt: number,
    payload: unknown,
    sideEffect?: (tx: Prisma.TransactionClient, event: IncidentEvent) => Promise<void>,
  ): Promise<IncidentEvent> {
    if (!isIncidentEventType(type)) {
      throw new EventRejected('unknown_type', `Unknown event type ${type}`);
    }
    const actorParsed = actorSchema.safeParse(actor);
    if (!actorParsed.success) throw new EventRejected('invalid_payload', 'Invalid actor');
    if (!Number.isInteger(occurredAt) || occurredAt < 0) {
      throw new EventRejected('invalid_payload', 'occurredAt must be a nonnegative integer');
    }
    const payloadParsed = payloadSchemaFor(type).safeParse(payload);
    if (!payloadParsed.success) throw payloadParsed.error;

    const event = await this.withSerializableRetry(() =>
      this.prisma.$transaction(
        async (tx) => {
          const appended = await this.appendLocked(tx, {
            incidentId,
            type,
            actor: actorParsed.data,
            occurredAt,
            payload: payloadParsed.data,
          });
          await sideEffect?.(tx, appended);
          return appended;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 20_000,
          timeout: 20_000,
        },
      ),
    );
    this.emitter.emit('appended', event);
    return event;
  }

  async list(incidentId: string, query: EventListQuery): Promise<IncidentEvent[]> {
    if (!Number.isInteger(query.limit) || query.limit < 1) {
      throw new EventRejected('invalid_payload', 'limit must be a positive integer');
    }
    const recordedAt =
      query.from !== undefined || query.to !== undefined
        ? {
            ...(query.from !== undefined ? { gte: BigInt(query.from) } : {}),
            ...(query.to !== undefined ? { lte: BigInt(query.to) } : {}),
          }
        : undefined;
    const rows = await this.prisma.event.findMany({
      where: {
        incidentId,
        ...(query.afterSeq !== undefined || query.beforeSeq !== undefined
          ? {
              seq: {
                ...(query.afterSeq !== undefined ? { gt: query.afterSeq } : {}),
                ...(query.beforeSeq !== undefined ? { lt: query.beforeSeq } : {}),
              },
            }
          : {}),
        ...(query.types !== undefined && query.types.length > 0
          ? { type: { in: query.types } }
          : {}),
        ...(recordedAt !== undefined ? { recordedAt } : {}),
      },
      orderBy: { seq: query.newestFirst ? 'desc' : 'asc' },
      take: query.limit,
    });
    return rows.map((row) => readStoredEvent(row));
  }

  async verifyChain(incidentId: string): Promise<ChainVerification> {
    const rows = await this.prisma.event.findMany({
      where: { incidentId },
      orderBy: { seq: 'asc' },
    });
    const events: IncidentEvent[] = [];
    for (const row of rows) {
      const parsed = incidentEventSchema.safeParse(storedEventInput(row));
      if (!parsed.success) return { ok: false, brokenAtSeq: row.seq };
      events.push(parsed.data);
    }
    return verifyChainRows(events);
  }

  private async appendLocked(
    tx: Prisma.TransactionClient,
    input: {
      incidentId: string;
      type: IncidentEventType;
      actor: Actor;
      occurredAt: number;
      payload: unknown;
    },
  ): Promise<IncidentEvent> {
    await tx.$queryRaw`
      SELECT id FROM "Incident" WHERE id = ${input.incidentId}::uuid FOR UPDATE
    `;
    const incident = await tx.incident.findUnique({ where: { id: input.incidentId } });
    if (!incident) throw new EventRejected('not_found', 'Incident not found');

    let actorRole: ParticipantRole | undefined;
    if (
      incident.status === 'ended' &&
      input.type === 'bookmark.added' &&
      input.actor.kind === 'participant'
    ) {
      const participant = await tx.participant.findUnique({ where: { id: input.actor.id } });
      if (participant?.incidentId === input.incidentId) {
        const role = participantRoleSchema.safeParse(participant.role);
        if (role.success) actorRole = role.data;
      }
    }
    if (
      !canAppend({
        status: incident.status,
        type: input.type,
        actor: input.actor,
        ownerParticipantId: incident.ownerParticipantId,
        actorRole,
      })
    ) {
      throw new EventRejected('ended', 'Incident has ended');
    }

    const latest = await tx.event.findFirst({
      where: { incidentId: input.incidentId },
      orderBy: { seq: 'desc' },
    });
    const seq = (latest?.seq ?? 0) + 1;
    const prevHash = latest?.hash ?? '';
    const recordedAt = Date.now();
    const hash = eventHash({
      prevHash,
      seq,
      type: input.type,
      recordedAt,
      payload: input.payload,
    });
    const event = incidentEventSchema.parse({
      seq,
      incidentId: input.incidentId,
      type: input.type,
      actor: input.actor,
      occurredAt: input.occurredAt,
      recordedAt,
      prevHash,
      hash,
      payload: input.payload,
    });
    await tx.event.create({
      data: {
        incidentId: event.incidentId,
        seq: event.seq,
        type: event.type,
        actorKind: event.actor.kind,
        actorId: event.actor.id,
        occurredAt: BigInt(event.occurredAt),
        recordedAt: BigInt(event.recordedAt),
        payload: event.payload as Prisma.InputJsonValue,
        prevHash: event.prevHash,
        hash: event.hash,
      },
    });
    if (event.type === 'incident.ended') {
      await tx.incident.update({
        where: { id: event.incidentId },
        data: { status: 'ended', endedAt: BigInt(event.payload.endedAt) },
      });
    }
    return event;
  }

  private async withSerializableRetry<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= SERIALIZABLE_ATTEMPTS; attempt += 1) {
      try {
        return await run();
      } catch (error) {
        if (attempt === SERIALIZABLE_ATTEMPTS || !isSerializationFailure(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 20)));
      }
    }
    throw new Error('Event append failed');
  }
}

function isSerializationFailure(error: unknown): boolean {
  if (error instanceof ZodError || error instanceof EventRejected) return false;
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2034' || error.code === 'P2002')
  );
}

type EventRow = {
  incidentId: string;
  seq: number;
  type: string;
  actorKind: string;
  actorId: string;
  occurredAt: bigint;
  recordedAt: bigint;
  payload: Prisma.JsonValue;
  prevHash: string;
  hash: string;
};

function storedEventInput(row: EventRow) {
  return {
    seq: row.seq,
    incidentId: row.incidentId,
    type: row.type,
    actor: { kind: row.actorKind, id: row.actorId },
    occurredAt: Number(row.occurredAt),
    recordedAt: Number(row.recordedAt),
    payload: row.payload,
    prevHash: row.prevHash,
    hash: row.hash,
  };
}

function readStoredEvent(row: EventRow): IncidentEvent {
  const parsed = incidentEventSchema.safeParse(storedEventInput(row));
  if (!parsed.success) {
    throw new EventRejected(
      'invalid_payload',
      `Stored event ${row.incidentId}#${row.seq} is invalid`,
    );
  }
  return parsed.data;
}
