import type {
  CommandAckPayload,
  EventsBatchPayload,
  IncidentEvent,
  IncidentState,
  SnapshotPayload,
  SocketCommandOf,
  SocketCommandReply,
  SocketCommandType,
} from '@lir/shared';
import { io, type ManagerOptions, type SocketOptions } from 'socket.io-client';
import { API_BASE_URL } from '../api';
import { OutboxStore, type OutboxCommand } from './outbox';
import {
  realtimeStore,
  type ConnectionState,
  type RealtimeStoreApi,
  type RealtimeStoreState,
} from './store';

export const RECONNECT_INITIAL_DELAY_MS = 500;
export const RECONNECT_MAX_DELAY_MS = 10_000;
export const RECONNECT_JITTER_FACTOR = 0.5;

export function computeReconnectDelayMs(attempt: number, random: number = Math.random()): number {
  const clampedRandom = Math.min(1, Math.max(0, random));
  const base = Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_INITIAL_DELAY_MS * 2 ** Math.max(0, attempt),
  );
  const minDelay = base * (1 - RECONNECT_JITTER_FACTOR);
  return Math.min(RECONNECT_MAX_DELAY_MS, Math.round(minDelay + (base - minDelay) * clampedRandom));
}

export interface RealtimeSocketLike {
  connected: boolean;
  io: {
    on(event: string, listener: (...args: unknown[]) => void): unknown;
    off?(event: string, listener: (...args: unknown[]) => void): unknown;
  };
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  connect(): unknown;
  disconnect(): unknown;
}

export type SocketFactory = (
  url: string,
  options: Partial<ManagerOptions & SocketOptions>,
) => RealtimeSocketLike;

export interface RealtimeClientOptions {
  incidentId: string;
  sessionToken: string;
  url?: string;
  store?: RealtimeStoreApi;
  outbox?: OutboxStore;
  socketFactory?: SocketFactory;
  now?: () => number;
  createId?: () => string;
}

function defaultCreateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16);
    const nibble = char === 'x' ? rand : (rand & 0x3) | 0x8;
    return nibble.toString(16);
  });
}

function isNavigatorOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export class RealtimeClient {
  readonly incidentId: string;
  readonly store: RealtimeStoreApi;
  readonly outbox: OutboxStore;

  private readonly sessionToken: string;
  private readonly url: string;
  private readonly socketFactory: SocketFactory;
  private readonly now: () => number;
  private readonly createId: () => string;

  private socket: RealtimeSocketLike | null = null;
  private intentionallyDisconnected = false;
  private synced = false;
  private inFlightCommands = new Set<string>();
  private inFlightRangeFrom: number | null = null;
  private eventListeners = new Set<(event: IncidentEvent) => void>();
  private onOnlineListener: (() => void) | null = null;
  private onOfflineListener: (() => void) | null = null;

  constructor(options: RealtimeClientOptions) {
    this.incidentId = options.incidentId;
    this.sessionToken = options.sessionToken;
    this.url = options.url ?? API_BASE_URL;
    this.store = options.store ?? realtimeStore;
    this.outbox = options.outbox ?? new OutboxStore();
    this.socketFactory =
      options.socketFactory ??
      ((url, socketOptions) => io(url, socketOptions) as unknown as RealtimeSocketLike);
    this.now = options.now ?? (() => Date.now());
    this.createId = options.createId ?? defaultCreateId;
  }

  get connectionState(): ConnectionState {
    return this.store.getState().connectionState;
  }

  get lastEventAt(): number | null {
    return this.store.getState().lastEventAt;
  }

  get state(): IncidentState {
    return this.store.getState().incidentState;
  }

  subscribe(listener: (state: RealtimeStoreState) => void): () => void {
    return this.store.subscribe(listener);
  }

  onEvent(listener: (event: IncidentEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  async connect(): Promise<void> {
    this.intentionallyDisconnected = false;
    this.synced = false;
    this.inFlightCommands.clear();
    this.inFlightRangeFrom = null;

    if (this.store.getState().incidentId !== this.incidentId) {
      this.store.getState().reset(this.incidentId);
    }

    const queued = await this.outbox.load(this.incidentId);
    this.store.getState().setOutbox(queued);

    this.attachNetworkListeners();

    if (!this.socket) {
      this.socket = this.createSocket();
    }

    if (isNavigatorOffline()) {
      this.store.getState().setConnectionState('offline');
      return;
    }

    this.store.getState().setConnectionState('connecting');
    this.socket.connect();
  }

  disconnect(): void {
    this.intentionallyDisconnected = true;
    this.synced = false;
    this.inFlightCommands.clear();
    this.inFlightRangeFrom = null;
    this.detachNetworkListeners();
    this.socket?.disconnect();
    this.store.getState().setConnectionState('offline');
  }

  emitHeartbeat(payload?: { batteryPercent?: number }): void {
    if (!this.socket?.connected) return;
    if (payload) {
      this.socket.emit('heartbeat', payload);
    } else {
      this.socket.emit('heartbeat');
    }
  }

  async sendCommand<TType extends SocketCommandType>(
    type: TType,
    payload: SocketCommandOf<TType>['payload'],
    options?: { clientId?: string; occurredAt?: number },
  ): Promise<string> {
    const timestamp = this.now();
    const command: OutboxCommand = {
      clientId: options?.clientId ?? this.createId(),
      incidentId: this.incidentId,
      type,
      payload,
      occurredAt: options?.occurredAt ?? timestamp,
      createdAt: timestamp,
    };

    await this.outbox.enqueue(command);
    this.store.getState().markCommandSending(command);

    if (
      this.socket?.connected &&
      this.store.getState().connectionState === 'connected' &&
      !isNavigatorOffline()
    ) {
      this.dispatchCommand(command);
    }

    return command.clientId;
  }

  async flushOutbox(): Promise<void> {
    const items = await this.outbox.load(this.incidentId);
    this.store.getState().setOutbox(items);
    if (!this.socket?.connected || isNavigatorOffline()) {
      return;
    }
    for (const item of items) {
      if (!this.inFlightCommands.has(item.clientId)) {
        this.dispatchCommand(item);
      }
    }
  }

  private createSocket(): RealtimeSocketLike {
    const socket = this.socketFactory(this.url, {
      auth: { sessionToken: this.sessionToken },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: RECONNECT_INITIAL_DELAY_MS,
      reconnectionDelayMax: RECONNECT_MAX_DELAY_MS,
      randomizationFactor: RECONNECT_JITTER_FACTOR,
      autoConnect: false,
    });

    socket.on('connect', () => {
      this.synced = false;
      this.inFlightCommands.clear();
      this.inFlightRangeFrom = null;
      this.store.getState().setConnectionState('connected');
      const lastSeq = this.store.getState().incidentState.lastSeq;
      socket.emit('hello', lastSeq > 0 ? { lastSeq } : {});
    });

    socket.on('snapshot', (raw: unknown) => {
      const payload = raw as SnapshotPayload;
      this.store.getState().applySnapshot(payload.state, payload.lastSeq);
      this.synced = true;
      this.inFlightRangeFrom = null;
      void this.flushOutbox();
    });

    socket.on('events.batch', (raw: unknown) => {
      const payload = raw as EventsBatchPayload;
      const { gap } = this.store.getState().applyEventsBatch(payload.events);
      if (gap) {
        this.requestMissingRange(gap.expectedSeq);
        return;
      }
      if (!payload.hasMore) {
        this.synced = true;
        this.inFlightRangeFrom = null;
        void this.flushOutbox();
      }
    });

    socket.on('incident-event', (raw: unknown) => {
      const event = raw as IncidentEvent;
      if (event.incidentId !== this.incidentId) return;
      for (const listener of this.eventListeners) {
        listener(event);
      }
      const { gap } = this.store.getState().applyEvent(event);
      if (gap) {
        this.requestMissingRange(gap.expectedSeq);
      }
    });

    socket.on('command.ack', (raw: unknown) => {
      const ack = raw as CommandAckPayload;
      if (ack && typeof ack.clientId === 'string' && typeof ack.seq === 'number') {
        void this.handleCommandAck(ack.clientId, ack.seq);
      }
    });

    socket.on('disconnect', () => {
      this.synced = false;
      this.inFlightCommands.clear();
      this.inFlightRangeFrom = null;
      if (this.intentionallyDisconnected || isNavigatorOffline()) {
        this.store.getState().setConnectionState('offline');
      } else {
        this.store.getState().setConnectionState('reconnecting');
      }
    });

    socket.on('connect_error', () => {
      this.synced = false;
      this.inFlightCommands.clear();
      if (isNavigatorOffline() || this.intentionallyDisconnected) {
        this.store.getState().setConnectionState('offline');
      } else if (this.store.getState().connectionState !== 'connecting') {
        this.store.getState().setConnectionState('reconnecting');
      }
    });

    socket.io.on('reconnect_attempt', () => {
      if (isNavigatorOffline() || this.intentionallyDisconnected) {
        this.store.getState().setConnectionState('offline');
      } else {
        this.store.getState().setConnectionState('reconnecting');
      }
    });

    return socket;
  }

  private requestMissingRange(fromSeq: number, toSeq?: number): void {
    if (!this.socket?.connected) return;
    if (this.inFlightRangeFrom !== null && this.inFlightRangeFrom <= fromSeq) {
      return;
    }
    this.inFlightRangeFrom = fromSeq;
    this.socket.emit('events.fetch', {
      fromSeq,
      ...(toSeq !== undefined ? { toSeq } : {}),
    });
  }

  private dispatchCommand(command: OutboxCommand): void {
    if (!this.socket?.connected) return;
    this.inFlightCommands.add(command.clientId);
    this.socket.emit(
      'command',
      {
        clientId: command.clientId,
        type: command.type,
        occurredAt: command.occurredAt,
        payload: command.payload,
      },
      (reply?: SocketCommandReply) => {
        if (!reply) return;
        if (reply.ok) {
          void this.handleCommandAck(reply.clientId, reply.seq);
          return;
        }
        this.inFlightCommands.delete(command.clientId);
        if (reply.code === 'forbidden' || reply.code === 'invalid_payload') {
          void this.outbox.remove(this.incidentId, command.clientId);
        }
      },
    );
  }

  private async handleCommandAck(clientId: string, seq: number): Promise<void> {
    this.inFlightCommands.delete(clientId);
    await this.outbox.remove(this.incidentId, clientId);
    this.store.getState().markCommandSent(clientId, seq);
  }

  private attachNetworkListeners(): void {
    if (typeof window === 'undefined' || this.onOnlineListener || this.onOfflineListener) {
      return;
    }
    this.onOfflineListener = () => {
      this.synced = false;
      this.inFlightCommands.clear();
      this.store.getState().setConnectionState('offline');
    };
    this.onOnlineListener = () => {
      if (this.intentionallyDisconnected) return;
      if (!this.socket?.connected) {
        this.store.getState().setConnectionState('reconnecting');
        this.socket?.connect();
      } else if (this.synced) {
        void this.flushOutbox();
      }
    };
    window.addEventListener('offline', this.onOfflineListener);
    window.addEventListener('online', this.onOnlineListener);
  }

  private detachNetworkListeners(): void {
    if (typeof window === 'undefined') return;
    if (this.onOfflineListener) {
      window.removeEventListener('offline', this.onOfflineListener);
      this.onOfflineListener = null;
    }
    if (this.onOnlineListener) {
      window.removeEventListener('online', this.onOnlineListener);
      this.onOnlineListener = null;
    }
  }
}
