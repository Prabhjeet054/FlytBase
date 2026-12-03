import type {
  CommandAckPayload,
  EventsBatchPayload,
  IncidentEvent,
  IncidentState,
  Message,
  SnapshotPayload,
  SocketCommandOf,
  SocketCommandReply,
  SocketCommandType,
  TelemetryValue,
} from '@lir/shared';
import { droneCameraViewSchema } from '@lir/shared';
import { io, type ManagerOptions, type SocketOptions } from 'socket.io-client';
import { API_BASE_URL } from '../api';
import { CLOCK_SYNC_CONNECT_SAMPLES, CLOCK_SYNC_INTERVAL_MS, ClockSyncTracker } from './clock';
import { OutboxStore, type OutboxCommand } from './outbox';
import {
  ConnectionQualityTracker,
  estimatePayloadBytes,
  getNavigatorConnection,
  type ConnectionQuality,
} from './quality';
import {
  realtimeStore,
  type ConnectionState,
  type LiveParticipantPosition,
  type PresenceDeltaItem,
  type RealtimeStoreApi,
  type RealtimeStoreState,
} from './store';

export const RECONNECT_INITIAL_DELAY_MS = 500;
export const RECONNECT_MAX_DELAY_MS = 10_000;
export const RECONNECT_JITTER_FACTOR = 0.5;
export const HEARTBEAT_INTERVAL_MS = 5_000;

export function computeReconnectDelayMs(attempt: number, random: number = Math.random()): number {
  const clampedRandom = Math.min(1, Math.max(0, random));
  const base = Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_INITIAL_DELAY_MS * 2 ** Math.max(0, attempt),
  );
  const minDelay = base * (1 - RECONNECT_JITTER_FACTOR);
  return Math.min(RECONNECT_MAX_DELAY_MS, Math.round(minDelay + (base - minDelay) * clampedRandom));
}

export interface HeartbeatPayload {
  battery?: number;
  charging?: boolean;
  networkType?: string;
  visibility: 'visible' | 'hidden';
  downlinkMbps?: number;
  rttMs?: number;
  quality?: ConnectionQuality;
}

interface BatteryManagerLike {
  level: number;
  charging: boolean;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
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
  syncGlobalClock?: boolean;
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
  private readonly clockTracker: ClockSyncTracker;
  private readonly qualityTracker = new ConnectionQualityTracker();

  private socket: RealtimeSocketLike | null = null;
  private intentionallyDisconnected = false;
  private networkOffline = false;
  private synced = false;
  private inFlightCommands = new Set<string>();
  private inFlightRangeFrom: number | null = null;
  private thinnedSeqs = new Set<number>();
  private eventListeners = new Set<(event: IncidentEvent) => void>();
  private watchedStreams = new Set<string>();
  private clockSyncTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private cachedBattery: { battery: number; charging: boolean } | null = null;
  private batteryManager: BatteryManagerLike | null = null;
  private batteryUpdateListener: (() => void) | null = null;
  private onOnlineListener: (() => void) | null = null;
  private onOfflineListener: (() => void) | null = null;
  private onVisibilityChangeListener: (() => void) | null = null;
  private onConnectionChangeListener: (() => void) | null = null;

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
    this.clockTracker = new ClockSyncTracker(options.syncGlobalClock ?? true);
  }

  get connectionState(): ConnectionState {
    return this.store.getState().connectionState;
  }

  get quality(): ConnectionQuality {
    return this.store.getState().quality;
  }

  get rttMs(): number | null {
    return this.store.getState().rttMs;
  }

  get downlinkMbps(): number | null {
    return this.store.getState().downlinkMbps;
  }

  get clockOffsetMs(): number {
    return this.store.getState().clockOffsetMs;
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
    this.networkOffline = isNavigatorOffline();
    this.synced = false;
    this.inFlightCommands.clear();
    this.inFlightRangeFrom = null;

    if (this.store.getState().incidentId !== this.incidentId) {
      this.store.getState().reset(this.incidentId);
    }

    const queued = await this.outbox.load(this.incidentId);
    this.store.getState().setOutbox(queued);

    this.attachNetworkListeners();
    this.initBatteryObserver();

    if (!this.socket) {
      this.socket = this.createSocket();
    }

    if (isNavigatorOffline()) {
      this.updateConnectionState('offline');
      return;
    }

    this.updateConnectionState('connecting');
    this.socket.connect();
  }

  disconnect(): void {
    this.intentionallyDisconnected = true;
    this.synced = false;
    this.inFlightCommands.clear();
    this.inFlightRangeFrom = null;
    this.stopTimers();
    this.detachNetworkListeners();
    this.detachBatteryObserver();
    this.socket?.disconnect();
    this.updateConnectionState('offline');
  }

  buildHeartbeatPayload(): HeartbeatPayload {
    const now = this.now();
    const networkType = getNavigatorConnection()?.effectiveType;
    const visibility: 'visible' | 'hidden' =
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
        ? 'hidden'
        : 'visible';
    const downlinkMbps = this.qualityTracker.getEffectiveDownlinkMbps(now);
    const rttMs = this.qualityTracker.getRollingRttMs();
    const quality = this.qualityTracker.evaluateQuality(this.store.getState().connectionState, now);

    return {
      ...(this.cachedBattery
        ? { battery: this.cachedBattery.battery, charging: this.cachedBattery.charging }
        : {}),
      ...(networkType ? { networkType } : {}),
      visibility,
      ...(downlinkMbps !== null ? { downlinkMbps } : {}),
      ...(rttMs !== null ? { rttMs } : {}),
      quality,
    };
  }

  requestVideoStill(droneId: string): void {
    if (!this.socket?.connected) return;
    this.socket.emit('video.still.request', { droneId });
  }

  watchDroneStreams(
    droneIds: readonly string[],
    streamIds: readonly string[] = ['rgb', 'thermal'],
  ): void {
    const next = new Set<string>();
    for (const droneId of droneIds) {
      for (const streamId of streamIds) next.add(`${droneId}:${streamId}`);
    }
    if (!this.socket?.connected) {
      this.watchedStreams = next;
      return;
    }
    for (const key of this.watchedStreams) {
      if (next.has(key)) continue;
      const splitAt = key.indexOf(':');
      this.socket.emit('drone.video.unsubscribe', {
        droneId: key.slice(0, splitAt),
        streamId: key.slice(splitAt + 1),
      });
    }
    for (const key of next) {
      if (this.watchedStreams.has(key)) continue;
      const splitAt = key.indexOf(':');
      this.socket.emit('drone.video.subscribe', {
        droneId: key.slice(0, splitAt),
        streamId: key.slice(splitAt + 1),
      });
    }
    this.watchedStreams = next;
  }

  private flushWatchedStreams(): void {
    if (!this.socket?.connected) return;
    for (const key of this.watchedStreams) {
      const splitAt = key.indexOf(':');
      this.socket.emit('drone.video.subscribe', {
        droneId: key.slice(0, splitAt),
        streamId: key.slice(splitAt + 1),
      });
    }
  }

  emitHeartbeat(override?: Partial<HeartbeatPayload> & { batteryPercent?: number }): void {
    if (!this.socket?.connected) return;
    const base = this.buildHeartbeatPayload();
    this.socket.emit('heartbeat', override ? { ...base, ...override } : base);
  }

  /**
   * Send one phone camera frame (a CSI binary frame) and wait for the server's
   * ack. The time to ack is the sender's own measure of its uplink.
   */
  sendLiveFrame(frame: Uint8Array, timeoutMs = 8_000): Promise<{ ok: boolean; code?: string; ackMs: number }> {
    const socket = this.socket;
    const started = this.now();
    if (!socket?.connected) return Promise.resolve({ ok: false, code: 'offline', ackMs: 0 });
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, code: 'timeout', ackMs: this.now() - started });
      }, timeoutMs);
      socket.emit('live_share.frame', frame, (reply?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const ok = typeof reply === 'object' && reply !== null && 'ok' in reply && reply.ok === true;
        const code =
          typeof reply === 'object' && reply !== null && 'code' in reply && typeof reply.code === 'string'
            ? reply.code
            : undefined;
        resolve({ ok, ...(code ? { code } : {}), ackMs: this.now() - started });
      });
    });
  }

  async sendClockPing(): Promise<void> {
    const socket = this.socket;
    if (!socket?.connected) return;
    const t0 = this.now();

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (reply?: unknown) => {
        if (settled) return;
        settled = true;
        if (
          typeof reply === 'object' &&
          reply !== null &&
          'serverTime' in reply &&
          typeof reply.serverTime === 'number'
        ) {
          const t1 = this.now();
          const { sample } = this.clockTracker.addSample(t0, reply.serverTime, t1);
          this.qualityTracker.recordRtt(sample.rtt);
          this.qualityTracker.recordBytes(estimatePayloadBytes(reply), t1);
          this.syncMetricsToStore();
        }
        resolve();
      };

      const timeout = setTimeout(() => finish(undefined), 5_000);
      socket.emit('ping', { t0 }, (reply?: unknown) => {
        clearTimeout(timeout);
        finish(reply);
      });
    });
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
    const online = this.isOnline();
    if (type === 'position.sample' && !online) {
      // Offline: keep a thinned track plus the latest point, not every fix.
      const remaining = await this.outbox.coalescePositions(this.incidentId);
      this.store.getState().setOutbox(remaining);
    } else {
      this.store.getState().markCommandSending(command);
    }

    if (online) {
      this.dispatchCommand(command);
    }

    return command.clientId;
  }

  /** True when commands go straight to the server rather than into the outbox. */
  isOnline(): boolean {
    return Boolean(
      this.socket?.connected &&
        this.store.getState().connectionState === 'connected' &&
        !isNavigatorOffline() &&
        !this.networkOffline,
    );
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
      this.networkOffline = false;
      this.inFlightCommands.clear();
      this.inFlightRangeFrom = null;
      this.updateConnectionState('connected');
      this.startTimers();
      const lastSeq = this.store.getState().incidentState.lastSeq;
      socket.emit('hello', lastSeq > 0 ? { lastSeq } : {});
      this.flushWatchedStreams();
      void this.runInitialClockSync();
    });

    socket.on('snapshot', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      const payload = raw as SnapshotPayload;
      this.store.getState().applySnapshot(payload.state, payload.lastSeq);
      this.synced = true;
      this.inFlightRangeFrom = null;
      void this.flushOutbox();
    });

    socket.on('events.batch', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      const payload = raw as EventsBatchPayload;
      const { gap } = this.store
        .getState()
        .applyEventsBatch(payload.events, { thinnedSeqs: this.thinnedSeqs });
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

    socket.on('urgent.pending', (raw: unknown) => {
      const payload = raw as { messages?: Message[]; escalated?: boolean };
      const messages = (payload.messages ?? []).filter((message) => message.incidentId === this.incidentId);
      if (messages.length > 0) this.store.getState().addPendingUrgent(messages, payload.escalated === true);
    });

    socket.on('incident-event.thinned', (raw: unknown) => {
      if (typeof raw === 'object' && raw !== null && 'seqs' in raw && Array.isArray(raw.seqs)) {
        for (const seq of raw.seqs) {
          if (typeof seq === 'number' && Number.isInteger(seq) && seq > 0) {
            this.thinnedSeqs.add(seq);
          }
        }
      }
    });

    socket.on('incident-event', (raw: unknown, ack?: unknown) => {
      this.recordIncomingBytes(raw);
      const event = raw as IncidentEvent;
      if (typeof ack === 'function') {
        (ack as (reply: unknown) => void)({ ok: true });
      }
      if (event.incidentId !== this.incidentId) return;
      for (const listener of this.eventListeners) {
        listener(event);
      }
      const { gap } = this.store.getState().applyEvent(event, { thinnedSeqs: this.thinnedSeqs });
      if (gap) {
        this.requestMissingRange(gap.expectedSeq);
      }
    });

    socket.on('drone.video.paused', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      if (
        typeof raw === 'object' &&
        raw !== null &&
        'droneId' in raw &&
        typeof raw.droneId === 'string' &&
        'message' in raw &&
        typeof raw.message === 'string'
      ) {
        this.store.getState().setVideoPaused(raw.droneId, {
          message: raw.message,
          canRequestStill: 'canRequestStill' in raw ? Boolean(raw.canRequestStill) : true,
        });
      }
    });

    socket.on('drone.video.frame', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      if (
        typeof raw === 'object' &&
        raw !== null &&
        'droneId' in raw &&
        typeof raw.droneId === 'string'
      ) {
        const variant =
          'variant' in raw &&
          (raw.variant === 'full' || raw.variant === 'thumbnail' || raw.variant === 'still')
            ? raw.variant
            : undefined;
        if (variant !== 'still') {
          this.store.getState().setVideoPaused(raw.droneId, null);
        }
        this.store.getState().recordVideoFrame(
          {
            droneId: raw.droneId,
            capturedAt:
              'capturedAt' in raw && typeof raw.capturedAt === 'number'
                ? raw.capturedAt
                : undefined,
            streamId: 'streamId' in raw && typeof raw.streamId === 'string' ? raw.streamId : undefined,
            frameId: 'frameId' in raw && typeof raw.frameId === 'string' ? raw.frameId : undefined,
            variant,
            data: 'data' in raw && typeof raw.data === 'string' ? raw.data : undefined,
          },
          this.now(),
        );
      }
    });

    socket.on('drone.telemetry.live', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      if (
        typeof raw === 'object' &&
        raw !== null &&
        'droneId' in raw &&
        typeof raw.droneId === 'string' &&
        'capturedAt' in raw &&
        typeof raw.capturedAt === 'number' &&
        'receivedAt' in raw &&
        typeof raw.receivedAt === 'number' &&
        'fields' in raw &&
        typeof raw.fields === 'object' &&
        raw.fields !== null
      ) {
        const camera =
          'camera' in raw ? droneCameraViewSchema.safeParse(raw.camera) : { success: false as const };
        this.store.getState().applyLiveTelemetry({
          droneId: raw.droneId,
          capturedAt: raw.capturedAt,
          receivedAt: raw.receivedAt,
          fields: raw.fields as Record<string, TelemetryValue>,
          ...('position' in raw && typeof raw.position === 'object' && raw.position !== null
            ? { position: raw.position as { lat: number; lng: number; headingDeg?: number } }
            : {}),
          ...(camera.success ? { camera: camera.data } : {}),
        });
      }
    });

    socket.on('participant.position.live', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      const position = parseLivePosition(raw);
      if (position) this.store.getState().applyLivePosition(position);
    });

    socket.on('presence.delta', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      if (typeof raw === 'object' && raw !== null && 'deltas' in raw && Array.isArray(raw.deltas)) {
        this.store.getState().applyPresenceDeltas(raw.deltas as PresenceDeltaItem[]);
      }
    });

    socket.on('command.ack', (raw: unknown) => {
      this.recordIncomingBytes(raw);
      const ack = raw as CommandAckPayload;
      if (ack && typeof ack.clientId === 'string' && typeof ack.seq === 'number') {
        void this.handleCommandAck(ack.clientId, ack.seq);
      }
    });

    socket.on('disconnect', () => {
      this.synced = false;
      this.inFlightCommands.clear();
      this.inFlightRangeFrom = null;
      this.stopTimers();
      if (this.intentionallyDisconnected || this.networkOffline || isNavigatorOffline()) {
        this.updateConnectionState('offline');
      } else {
        this.updateConnectionState('reconnecting');
      }
    });

    socket.on('connect_error', () => {
      this.synced = false;
      this.inFlightCommands.clear();
      if (isNavigatorOffline() || this.intentionallyDisconnected) {
        this.updateConnectionState('offline');
      } else if (this.store.getState().connectionState !== 'connecting') {
        this.updateConnectionState('reconnecting');
      }
    });

    socket.io.on('reconnect_attempt', () => {
      if (isNavigatorOffline() || this.intentionallyDisconnected) {
        this.updateConnectionState('offline');
      } else {
        this.updateConnectionState('reconnecting');
      }
    });

    return socket;
  }

  private async runInitialClockSync(): Promise<void> {
    for (let i = 0; i < CLOCK_SYNC_CONNECT_SAMPLES; i += 1) {
      if (!this.socket?.connected) return;
      await this.sendClockPing();
    }
  }

  private startTimers(): void {
    this.stopTimers();
    this.clockSyncTimer = setInterval(() => {
      void this.sendClockPing();
    }, CLOCK_SYNC_INTERVAL_MS);
    this.heartbeatTimer = setInterval(() => {
      this.emitHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopTimers(): void {
    if (this.clockSyncTimer !== null) {
      clearInterval(this.clockSyncTimer);
      this.clockSyncTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private recordIncomingBytes(payload: unknown): void {
    const now = this.now();
    const bytes = estimatePayloadBytes(payload);
    this.qualityTracker.recordBytes(bytes, now);
    this.syncMetricsToStore(now);
  }

  private updateConnectionState(connectionState: ConnectionState): void {
    const quality = this.qualityTracker.evaluateQuality(connectionState, this.now());
    this.store.getState().setConnectionState(connectionState, quality);
  }

  private syncMetricsToStore(now: number = this.now()): void {
    const connectionState = this.store.getState().connectionState;
    this.store.getState().setNetworkMetrics({
      quality: this.qualityTracker.evaluateQuality(connectionState, now),
      rttMs: this.qualityTracker.getRollingRttMs(),
      downlinkMbps: this.qualityTracker.getEffectiveDownlinkMbps(now),
      clockOffsetMs: this.clockTracker.getOffsetMs(),
    });
  }

  private initBatteryObserver(): void {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<BatteryManagerLike>;
    };
    if (typeof nav.getBattery !== 'function' || this.batteryManager) return;

    void nav
      .getBattery()
      .then((manager) => {
        if (this.intentionallyDisconnected) return;
        this.batteryManager = manager;
        const update = () => {
          this.cachedBattery = {
            battery: Math.round(Math.min(1, Math.max(0, manager.level)) * 100),
            charging: Boolean(manager.charging),
          };
        };
        update();
        this.batteryUpdateListener = update;
        manager.addEventListener?.('levelchange', update);
        manager.addEventListener?.('chargingchange', update);
      })
      .catch(() => undefined);
  }

  private detachBatteryObserver(): void {
    if (this.batteryManager && this.batteryUpdateListener) {
      this.batteryManager.removeEventListener?.('levelchange', this.batteryUpdateListener);
      this.batteryManager.removeEventListener?.('chargingchange', this.batteryUpdateListener);
    }
    this.batteryManager = null;
    this.batteryUpdateListener = null;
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
    if (typeof window !== 'undefined' && !this.onOnlineListener && !this.onOfflineListener) {
      this.onOfflineListener = () => {
        this.networkOffline = true;
        this.synced = false;
        this.inFlightCommands.clear();
        this.stopTimers();
        this.qualityTracker.reset();
        this.socket?.disconnect();
        this.updateConnectionState('offline');
      };
      this.onOnlineListener = () => {
        this.networkOffline = false;
        if (this.intentionallyDisconnected) return;
        if (!this.socket?.connected) {
          this.updateConnectionState('reconnecting');
          this.socket?.connect();
        } else {
          this.updateConnectionState('connected');
          this.startTimers();
          this.emitHeartbeat();
          void this.runInitialClockSync();
          if (this.synced) {
            void this.flushOutbox();
          }
        }
      };
      window.addEventListener('offline', this.onOfflineListener);
      window.addEventListener('online', this.onOnlineListener);
    }
    if (typeof document !== 'undefined' && !this.onVisibilityChangeListener) {
      this.onVisibilityChangeListener = () => {
        this.emitHeartbeat();
      };
      document.addEventListener('visibilitychange', this.onVisibilityChangeListener);
    }
    const connection = getNavigatorConnection();
    if (connection?.addEventListener && !this.onConnectionChangeListener) {
      this.onConnectionChangeListener = () => {
        this.syncMetricsToStore();
        this.emitHeartbeat();
        void this.sendClockPing();
      };
      connection.addEventListener('change', this.onConnectionChangeListener);
    }
  }

  private detachNetworkListeners(): void {
    if (typeof window !== 'undefined') {
      if (this.onOfflineListener) {
        window.removeEventListener('offline', this.onOfflineListener);
        this.onOfflineListener = null;
      }
      if (this.onOnlineListener) {
        window.removeEventListener('online', this.onOnlineListener);
        this.onOnlineListener = null;
      }
    }
    if (typeof document !== 'undefined' && this.onVisibilityChangeListener) {
      document.removeEventListener('visibilitychange', this.onVisibilityChangeListener);
      this.onVisibilityChangeListener = null;
    }
    const connection = getNavigatorConnection();
    if (connection?.removeEventListener && this.onConnectionChangeListener) {
      connection.removeEventListener('change', this.onConnectionChangeListener);
      this.onConnectionChangeListener = null;
    }
  }
}

function parseLivePosition(raw: unknown): LiveParticipantPosition | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.participantId !== 'string' ||
    typeof value.lat !== 'number' ||
    typeof value.lng !== 'number' ||
    typeof value.capturedAt !== 'number' ||
    typeof value.receivedAt !== 'number'
  ) {
    return null;
  }
  const optionalNumber = (key: string) =>
    typeof value[key] === 'number' ? { [key]: value[key] as number } : {};
  return {
    participantId: value.participantId,
    lat: value.lat,
    lng: value.lng,
    capturedAt: value.capturedAt,
    receivedAt: value.receivedAt,
    ...optionalNumber('accuracyM'),
    ...optionalNumber('headingDeg'),
    ...optionalNumber('speedMps'),
    ...(value.source === 'gps' || value.source === 'manual' ? { source: value.source } : {}),
  };
}
