import {
  GapError,
  createInitialState,
  eventVisibleTo,
  redactStateFor,
  eventsFetchPayloadSchema,
  helloPayloadSchema,
  reduce,
  type IncidentEvent,
  type IncidentState,
} from '@lir/shared';

function viewerOf(socket: Socket): string | undefined {
  const id = (socket.data as { participantId?: unknown } | undefined)?.participantId;
  return typeof id === 'string' ? id : undefined;
}
import type { Prisma, PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { Socket } from 'socket.io';
import type { EventStore } from '../events/eventStore.js';

export const SNAPSHOT_INTERVAL = 500;
export const SNAPSHOT_BEHIND_THRESHOLD = 5_000;
export const EVENT_BATCH_SIZE = 200;

export class IncidentProjectionManager {
  private readonly projections = new Map<string, IncidentState>();
  private readonly loading = new Map<string, Promise<IncidentState>>();
  private readonly pendingSnapshots = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly eventStore: EventStore,
    private readonly logger: FastifyBaseLogger,
  ) {}

  async hydrateActiveIncidents(): Promise<void> {
    if (
      typeof this.prisma.incident?.findMany !== 'function' ||
      typeof this.eventStore.list !== 'function'
    ) {
      return;
    }
    const active = await this.prisma.incident.findMany({
      where: { status: 'active' },
      select: { id: true },
    });
    for (const incident of active) {
      await this.getOrLoad(incident.id);
    }
  }

  getProjection(incidentId: string): IncidentState | undefined {
    return this.projections.get(incidentId);
  }

  async getOrLoad(incidentId: string, forceReload = false): Promise<IncidentState> {
    if (!forceReload) {
      const existing = this.projections.get(incidentId);
      if (existing) return existing;
    }

    const inFlight = this.loading.get(incidentId);
    if (inFlight && !forceReload) return inFlight;

    const loadPromise = this.loadFromStore(incidentId).finally(() => {
      if (this.loading.get(incidentId) === loadPromise) {
        this.loading.delete(incidentId);
      }
    });
    this.loading.set(incidentId, loadPromise);
    return loadPromise;
  }

  private async loadFromStore(incidentId: string): Promise<IncidentState> {
    let state = createInitialState();

    if (typeof this.prisma.incidentSnapshot?.findFirst === 'function') {
      const snapshot = await this.prisma.incidentSnapshot.findFirst({
        where: { incidentId },
        orderBy: { seq: 'desc' },
      });
      if (snapshot) {
        state = snapshot.state as unknown as IncidentState;
      }
    }

    if (typeof this.eventStore.list === 'function') {
      let afterSeq = state.lastSeq;
      while (true) {
        const events = await this.eventStore.list(incidentId, {
          afterSeq,
          limit: 1_000,
        });
        if (events.length === 0) break;
        for (const event of events) {
          state = reduce(state, event);
        }
        afterSeq = events[events.length - 1]!.seq;
        if (events.length < 1_000) break;
      }
    }

    this.projections.set(incidentId, state);
    return state;
  }

  applyAppendedEvent(event: IncidentEvent): void {
    const current = this.projections.get(event.incidentId);
    if (!current) {
      if (event.seq === 1) {
        const next = reduce(createInitialState(), event);
        this.projections.set(event.incidentId, next);
        this.maybePersistSnapshot(event.incidentId, next, event.recordedAt);
      } else {
        void this.getOrLoad(event.incidentId, true).catch((error: unknown) => {
          this.logger.error(
            { err: error, incidentId: event.incidentId, seq: event.seq },
            'failed to hydrate incident projection on appended event',
          );
        });
      }
      return;
    }

    try {
      const next = reduce(current, event);
      if (next !== current) {
        this.projections.set(event.incidentId, next);
        if (event.seq % SNAPSHOT_INTERVAL === 0) {
          this.maybePersistSnapshot(event.incidentId, next, event.recordedAt);
        }
      }
    } catch (error) {
      if (error instanceof GapError) {
        this.logger.warn(
          {
            incidentId: event.incidentId,
            expectedSeq: error.expectedSeq,
            actualSeq: error.actualSeq,
          },
          'projection gap detected; reloading from event store',
        );
        void this.getOrLoad(event.incidentId, true).catch((reloadError: unknown) => {
          this.logger.error(
            { err: reloadError, incidentId: event.incidentId },
            'failed to reload incident projection after gap',
          );
        });
        return;
      }
      throw error;
    }
  }

  private maybePersistSnapshot(incidentId: string, state: IncidentState, recordedAt: number): void {
    if (typeof this.prisma.incidentSnapshot?.upsert !== 'function') {
      return;
    }
    const task = this.prisma.incidentSnapshot
      .upsert({
        where: { incidentId_seq: { incidentId, seq: state.lastSeq } },
        create: {
          incidentId,
          seq: state.lastSeq,
          state: state as unknown as Prisma.InputJsonValue,
          createdAt: BigInt(recordedAt),
        },
        update: {},
      })
      .then(() => undefined)
      .catch((error: unknown) => {
        this.logger.error(
          { err: error, incidentId, seq: state.lastSeq },
          'failed to persist incident snapshot',
        );
      })
      .finally(() => {
        this.pendingSnapshots.delete(task);
      });
    this.pendingSnapshots.add(task);
  }

  async flushSnapshots(): Promise<void> {
    await Promise.allSettled(Array.from(this.pendingSnapshots));
  }

  async handleHello(socket: Socket, rawPayload: unknown): Promise<void> {
    const incidentId = socket.data.incidentId;
    if (typeof incidentId !== 'string') return;

    const parsed = helloPayloadSchema.safeParse(rawPayload ?? {});
    const requestedLastSeq = parsed.success ? parsed.data.lastSeq : undefined;
    const state = await this.getOrLoad(incidentId);

    if (
      requestedLastSeq === undefined ||
      requestedLastSeq < 0 ||
      requestedLastSeq > state.lastSeq ||
      state.lastSeq - requestedLastSeq > SNAPSHOT_BEHIND_THRESHOLD
    ) {
      socket.emit('snapshot', { state: redactStateFor(state, viewerOf(socket)), lastSeq: state.lastSeq });
      return;
    }

    await this.emitEventBatches(socket, incidentId, requestedLastSeq, state.lastSeq);
  }

  async handleFetchRange(socket: Socket, rawPayload: unknown): Promise<void> {
    const incidentId = socket.data.incidentId;
    if (typeof incidentId !== 'string') return;

    const parsed = eventsFetchPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) return;

    const state = await this.getOrLoad(incidentId);
    const fromSeq = parsed.data.fromSeq;
    const toSeq = Math.min(parsed.data.toSeq ?? state.lastSeq, state.lastSeq);

    if (toSeq < fromSeq) {
      socket.emit('events.batch', { events: [], hasMore: false });
      return;
    }

    if (state.lastSeq - (fromSeq - 1) > SNAPSHOT_BEHIND_THRESHOLD) {
      socket.emit('snapshot', { state: redactStateFor(state, viewerOf(socket)), lastSeq: state.lastSeq });
      return;
    }

    await this.emitEventBatches(socket, incidentId, fromSeq - 1, toSeq);
  }

  private async emitEventBatches(
    socket: Socket,
    incidentId: string,
    afterSeq: number,
    targetSeq: number,
  ): Promise<void> {
    if (afterSeq >= targetSeq || typeof this.eventStore.list !== 'function') {
      socket.emit('events.batch', { events: [], hasMore: false });
      return;
    }

    let cursor = afterSeq;
    while (cursor < targetSeq) {
      const remaining = targetSeq - cursor;
      const limit = Math.min(EVENT_BATCH_SIZE, remaining);
      const batch = await this.eventStore.list(incidentId, {
        afterSeq: cursor,
        limit,
      });
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1]!.seq;
      const hasMore = cursor < targetSeq && batch.length === limit;
      const viewer = viewerOf(socket);
      const hidden = batch.filter((event) => !eventVisibleTo(event, viewer)).map((event) => event.seq);
      if (hidden.length > 0) socket.emit('incident-event.thinned', { seqs: hidden });
      socket.emit('events.batch', {
        events: hidden.length ? batch.filter((event) => eventVisibleTo(event, viewer)) : batch,
        hasMore,
      });
      if (batch.length < limit) break;
    }
  }
}
