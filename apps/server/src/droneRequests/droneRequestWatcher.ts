import {
  FOLLOW_LOST_AFTER_MS,
  droneCoversTarget,
  type DroneRequest,
  type IncidentEvent,
} from '@lir/shared';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';

export interface DroneRequestWatcherDeps {
  eventStore: EventStore;
  projections: IncidentProjectionManager;
  now?: () => number;
  /** How often accepted requests are checked against the live footprints. */
  intervalMs?: number;
  setInterval?: (callback: () => void, ms: number) => unknown;
  clearInterval?: (timer: unknown) => void;
}

const ACTOR = { kind: 'system', id: 'drone-request-watcher' } as const;

/**
 * Watches accepted drone requests against the assigned drone's live footprint:
 * - accepted → in_progress as soon as the footprint covers the target;
 * - for follow requests in progress, `coverage: 'lost'` once the people
 *   followed have been out of the footprint for 20 s, and back to `covered`
 *   when they are seen again. Everyone involved learns from that event.
 */
export class DroneRequestWatcher {
  /** incidentId → ids of accepted or in-progress requests. */
  private readonly active = new Map<string, Set<string>>();
  /** requestId → when the drone last stopped covering the target. */
  private readonly outOfViewSince = new Map<string, number>();
  private readonly pending = new Set<string>();
  private timer: unknown = null;
  private readonly now: () => number;

  constructor(private readonly deps: DroneRequestWatcherDeps) {
    this.now = deps.now ?? Date.now;
  }

  handleEvent(event: IncidentEvent): void {
    if (event.type !== 'drone_request.created' && event.type !== 'drone_request.updated') return;
    const request = event.payload;
    const ids = this.active.get(event.incidentId) ?? new Set<string>();
    if (request.status === 'accepted' || request.status === 'in_progress') ids.add(request.id);
    else {
      ids.delete(request.id);
      this.outOfViewSince.delete(request.id);
    }
    if (ids.size > 0) this.active.set(event.incidentId, ids);
    else this.active.delete(event.incidentId);
    this.ensureTimer();
  }

  /** Check every watched request once (also called by the timer). */
  async tick(): Promise<void> {
    await Promise.all([...this.active.keys()].map((incidentId) => this.check(incidentId)));
  }

  close(): void {
    this.stopTimer();
    this.active.clear();
  }

  private ensureTimer(): void {
    if (this.active.size === 0) {
      this.stopTimer();
      return;
    }
    if (this.timer !== null) return;
    const every = this.deps.intervalMs ?? 1_000;
    const start =
      this.deps.setInterval ?? ((callback: () => void, ms: number) => setInterval(callback, ms));
    this.timer = start(() => void this.tick(), every);
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    const stop =
      this.deps.clearInterval ??
      ((timer: unknown) => clearInterval(timer as ReturnType<typeof setInterval>));
    stop(this.timer);
    this.timer = null;
  }

  private async check(incidentId: string): Promise<void> {
    const ids = this.active.get(incidentId);
    if (!ids) return;
    const state = await this.deps.projections.getOrLoad(incidentId);
    if (state.incident?.status === 'ended') {
      this.active.delete(incidentId);
      this.ensureTimer();
      return;
    }
    const now = this.now();
    for (const id of ids) {
      const request = state.droneRequests[id];
      if (!request?.assignedDroneId || this.pending.has(id)) continue;
      const covered = droneCoversTarget(state, request.assignedDroneId, request.target, now);
      if (request.status === 'accepted') {
        if (covered) {
          await this.update(incidentId, request, {
            status: 'in_progress',
            timestamps: { ...request.timestamps, startedAt: now, updatedAt: now },
            ...(request.kind === 'follow'
              ? { coverage: 'covered' as const, coverageChangedAt: now }
              : {}),
          });
        }
        continue;
      }
      if (request.status !== 'in_progress' || request.kind !== 'follow') continue;
      if (covered) {
        this.outOfViewSince.delete(id);
        if (request.coverage === 'lost') {
          await this.update(incidentId, request, { coverage: 'covered', coverageChangedAt: now });
        }
        continue;
      }
      const since = this.outOfViewSince.get(id) ?? now;
      this.outOfViewSince.set(id, since);
      if (request.coverage !== 'lost' && now - since > FOLLOW_LOST_AFTER_MS) {
        await this.update(incidentId, request, { coverage: 'lost', coverageChangedAt: now });
      }
    }
  }

  private async update(
    incidentId: string,
    request: DroneRequest,
    changes: Partial<DroneRequest>,
  ): Promise<void> {
    this.pending.add(request.id);
    try {
      const at = this.now();
      await this.deps.eventStore.append(incidentId, 'drone_request.updated', ACTOR, at, {
        ...request,
        ...changes,
        timestamps: { ...request.timestamps, ...changes.timestamps, updatedAt: at },
      });
    } finally {
      this.pending.delete(request.id);
    }
  }
}
