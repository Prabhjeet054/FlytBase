import type { Prisma, PrismaClient } from '@prisma/client';
import { POSITION_SHARING, positionSchema, type Actor, type IncidentEvent } from '@lir/shared';
import { EventRejected } from '../events/errors.js';
import type { EventStore } from '../events/eventStore.js';
import { shouldAppendPositionEvent, type PositionPoint } from './thin.js';
import { normalizeSampleTimestamps, type SampleTimestampLogger } from './timestamps.js';

export type RecordPositionInput = {
  incidentId: string;
  subjectKind: 'participant' | 'drone';
  subjectId: string;
  lat: number;
  lng: number;
  accuracy?: number;
  heading?: number;
  speed?: number;
  source?: 'gps' | 'manual';
  /** Captured offline and sent later from the outbox; capturedAt may be minutes old. */
  queued?: boolean;
  capturedAt?: number;
  receivedAt?: number;
  actor: Actor;
  occurredAt: number;
  logger?: SampleTimestampLogger;
};

export interface RecordedPosition {
  sampleId: string;
  event: IncidentEvent | null;
  /** The sample as other participants should see it live, logged or not. */
  live: ReturnType<typeof positionPayload>;
}

export async function recordPosition(
  prisma: PrismaClient,
  eventStore: EventStore,
  input: RecordPositionInput,
): Promise<RecordedPosition> {
  const incident = await prisma.incident.findUnique({ where: { id: input.incidentId } });
  if (!incident) throw new EventRejected('not_found', 'Incident not found');
  if (incident.status === 'ended') throw new EventRejected('ended', 'Incident has ended');

  const serverTime = input.receivedAt ?? Date.now();
  const normalized = normalizeSampleTimestamps(
    input.capturedAt,
    serverTime,
    input.logger,
    {
      kind: 'position',
      incidentId: input.incidentId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
    },
    input.queued ? { maxPastMs: POSITION_SHARING.maxQueuedAgeMs } : undefined,
  );

  const sample = await prisma.positionSample.create({
    data: {
      incidentId: input.incidentId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      lat: input.lat,
      lng: input.lng,
      accuracy: input.accuracy,
      heading: input.heading,
      speed: input.speed,
      source: input.source,
      queued: input.queued ?? false,
      capturedAt: BigInt(normalized.capturedAt),
      receivedAt: BigInt(normalized.receivedAt),
    },
  });

  try {
    const idField = input.subjectKind === 'participant' ? 'participantId' : 'droneId';
    const previous = await prisma.event.findFirst({
      where: {
        incidentId: input.incidentId,
        type: 'position.sampled',
        payload: { path: [idField], equals: input.subjectId },
      },
      orderBy: { seq: 'desc' },
    });
    const live = positionPayload(input, normalized);
    const previousPoint = previous ? pointOf(previous.payload) : undefined;
    // Queued offline points are thinned on their capture clock so a backfilled
    // track keeps one logged point per window instead of collapsing to one.
    const next: PositionPoint = {
      lat: input.lat,
      lng: input.lng,
      receivedAt: input.queued ? normalized.capturedAt : normalized.receivedAt,
    };
    const comparable =
      previousPoint && input.queued
        ? { ...previousPoint, receivedAt: previousPoint.capturedAt }
        : previousPoint;
    const appendable =
      !previous ||
      (input.queued && previousPoint && normalized.capturedAt < previousPoint.capturedAt) ||
      shouldAppendPositionEvent(comparable, next);
    if (!appendable) {
      return { sampleId: sample.id, event: null, live };
    }
    const event = await eventStore.append(
      input.incidentId,
      'position.sampled',
      input.actor,
      input.occurredAt,
      live,
    );
    return { sampleId: sample.id, event, live };
  } catch (error) {
    await prisma.positionSample.delete({ where: { id: sample.id } }).catch(() => undefined);
    throw error;
  }
}

function pointOf(
  payload: Prisma.JsonValue,
): (PositionPoint & { capturedAt: number }) | undefined {
  const parsed = positionSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  return {
    lat: parsed.data.lat,
    lng: parsed.data.lng,
    receivedAt: parsed.data.receivedAt,
    capturedAt: parsed.data.capturedAt,
  };
}

function positionPayload(
  input: RecordPositionInput,
  timestamps: { capturedAt: number; receivedAt: number },
) {
  return {
    lat: input.lat,
    lng: input.lng,
    capturedAt: timestamps.capturedAt,
    receivedAt: timestamps.receivedAt,
    ...(input.accuracy !== undefined ? { accuracyM: input.accuracy } : {}),
    ...(input.heading !== undefined ? { headingDeg: input.heading } : {}),
    ...(input.speed !== undefined ? { speedMps: input.speed } : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.subjectKind === 'participant'
      ? { participantId: input.subjectId }
      : { droneId: input.subjectId }),
  };
}
