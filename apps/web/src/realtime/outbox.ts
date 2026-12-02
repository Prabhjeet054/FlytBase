import { thinQueuedTrack, type SocketCommandType } from '@lir/shared';
import { createStore, del, get, set } from 'idb-keyval';

export interface OutboxCommand {
  clientId: string;
  incidentId: string;
  type: SocketCommandType;
  payload: unknown;
  occurredAt: number;
  createdAt: number;
}

export interface OutboxStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

function createDefaultStorage(): OutboxStorage {
  if (typeof indexedDB !== 'undefined') {
    const store = createStore('lir-realtime', 'outbox');
    return {
      get: <T>(key: string) => get<T>(key, store),
      set: (key: string, value: unknown) => set(key, value, store),
      del: (key: string) => del(key, store),
    };
  }
  const memory = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => memory.get(key) as T | undefined,
    set: async (key: string, value: unknown) => {
      memory.set(key, value);
    },
    del: async (key: string) => {
      memory.delete(key);
    },
  };
}

function outboxKey(incidentId: string): string {
  return `outbox:${incidentId}`;
}

export class OutboxStore {
  private readonly storage: OutboxStorage;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(storage?: OutboxStorage) {
    this.storage = storage ?? createDefaultStorage();
  }

  private runSerialized<T>(incidentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(incidentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.queues.set(incidentId, next);
    void next.finally(() => {
      if (this.queues.get(incidentId) === next) {
        this.queues.delete(incidentId);
      }
    });
    return next;
  }

  async load(incidentId: string): Promise<OutboxCommand[]> {
    return this.runSerialized(incidentId, async () => {
      const items = await this.storage.get<OutboxCommand[]>(outboxKey(incidentId));
      return Array.isArray(items) ? items : [];
    });
  }

  async enqueue(command: OutboxCommand): Promise<OutboxCommand[]> {
    return this.runSerialized(command.incidentId, async () => {
      const existing =
        (await this.storage.get<OutboxCommand[]>(outboxKey(command.incidentId))) ?? [];
      if (existing.some((item) => item.clientId === command.clientId)) {
        return existing;
      }
      const updated = [...existing, command];
      await this.storage.set(outboxKey(command.incidentId), updated);
      return updated;
    });
  }

  async remove(incidentId: string, clientId: string): Promise<OutboxCommand[]> {
    return this.runSerialized(incidentId, async () => {
      const existing = (await this.storage.get<OutboxCommand[]>(outboxKey(incidentId))) ?? [];
      const updated = existing.filter((item) => item.clientId !== clientId);
      if (updated.length === 0) {
        await this.storage.del(outboxKey(incidentId));
      } else {
        await this.storage.set(outboxKey(incidentId), updated);
      }
      return updated;
    });
  }

  /**
   * Keep only a thinned track of queued position samples: one per window plus the
   * latest. Other commands are untouched and keep their order.
   */
  async coalescePositions(incidentId: string, windowMs?: number): Promise<OutboxCommand[]> {
    return this.runSerialized(incidentId, async () => {
      const existing = (await this.storage.get<OutboxCommand[]>(outboxKey(incidentId))) ?? [];
      const positions = existing.filter((item) => item.type === 'position.sample');
      if (positions.length <= 1) return existing;
      const kept = new Set(
        thinQueuedTrack(
          positions.map((item) => ({ item, capturedAt: positionCapturedAt(item) })),
          windowMs,
        ).map((entry) => entry.item.clientId),
      );
      const updated = existing.filter(
        (item) => item.type !== 'position.sample' || kept.has(item.clientId),
      );
      if (updated.length !== existing.length) {
        await this.storage.set(outboxKey(incidentId), updated);
      }
      return updated;
    });
  }

  async clear(incidentId: string): Promise<void> {
    return this.runSerialized(incidentId, async () => {
      await this.storage.del(outboxKey(incidentId));
    });
  }
}

function positionCapturedAt(command: OutboxCommand): number {
  const payload = command.payload as { capturedAt?: unknown } | null;
  return typeof payload?.capturedAt === 'number' ? payload.capturedAt : command.createdAt;
}
