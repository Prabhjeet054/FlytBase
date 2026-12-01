import type { Prisma, PrismaClient } from '@prisma/client';
import { positionSchema, type Actor, type IncidentEvent } from '@lir/shared';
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
  source?: 'gps' | 'manual';
  capturedAt?: number;
  receivedAt?: number;
  actor: Actor;
  occurredAt: number;
  logger?: SampleTimestampLogger;
};

export async function recordPosition(
  prisma: PrismaClient,
  eventStore: EventStore,
  input: RecordPositionInput,
): Promise<{ sampleId: string; event: IncidentEvent | null }> {
  const incident = await prisma.incident.findUnique({ where: { id: input.incidentId } });
  if (!incident) throw new EventRejected('not_found', 'Incident not found');
  if (incident.status === 'ended') throw new EventRejected('ended', 'Incident has ended');

  const serverTime = input.receivedAt ?? Date.now();
  const normalized = normalizeSampleTimestamps(input.capturedAt, serverTime, input.logger, {
    kind: 'position',
    incidentId: input.incidentId,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
  });

  const sample = await prisma.positionSample.create({
    data: {
      incidentId: input.incidentId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      lat: input.lat,
      lng: input.lng,
      accuracy: input.accuracy,
      heading: input.heading,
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
    const next: PositionPoint = {
      lat: input.lat,
      lng: input.lng,
      receivedAt: normalized.receivedAt,
    };
    if (previous && !shouldAppendPositionEvent(pointOf(previous.payload), next)) {
      return { sampleId: sample.id, event: null };
    }
    const event = await eventStore.append(
      input.incidentId,
      'position.sampled',
      input.actor,
      input.occurredAt,
      positionPayload(input, normalized),
    );
    return { sampleId: sample.id, event };
  } catch (error) {
    await prisma.positionSample.delete({ where: { id: sample.id } }).catch(() => undefined);
    throw error;
  }
}

function pointOf(payload: Prisma.JsonValue): PositionPoint | undefined {
  const parsed = positionSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  return { lat: parsed.data.lat, lng: parsed.data.lng, receivedAt: parsed.data.receivedAt };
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
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.subjectKind === 'participant'
      ? { participantId: input.subjectId }
      : { droneId: input.subjectId }),
  };
}
