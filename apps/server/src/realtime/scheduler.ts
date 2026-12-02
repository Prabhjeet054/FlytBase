import { randomUUID } from 'node:crypto';
import {
  Priority,
  eventVisibleTo,
  priorityOf,
  type DroneCameraView,
  type IncidentEvent,
  type TelemetryValue,
} from '@lir/shared';
import { droneStreamRoom } from './rooms.js';

export const SCHEDULER_TICK_MS = 50;
export const DEFAULT_DOWNLINK_MBPS = 2;
export const MAX_TICK_BUDGET_BYTES = 512_000;
export const MIN_ACTIVE_TICK_BUDGET_BYTES = 160;
export const WRITE_BUFFER_SCALE_DENOMINATOR = 32;
export const WRITE_BUFFER_HIGH_WATERMARK = 16;
export const WRITE_BUFFER_PAUSE_WATERMARK = 64;
export const P0_RETRY_INTERVAL_MS = 1_000;
export const VIDEO_PAUSED_MESSAGE = 'Video paused to save bandwidth — tap to load a still';

export type SchedulerQuality = 'good' | 'poor' | 'bad' | 'very_bad';
export type VideoAdaptationMode = '5fps' | '1fps' | 'thumbnail_5s' | 'paused';

export const PRIORITY_ORDER: readonly Priority[] = [
  Priority.P0,
  Priority.P1,
  Priority.P2,
  Priority.P3,
  Priority.P4,
  Priority.P5,
] as const;

export const VIDEO_INTERVAL_MS: Record<SchedulerQuality, number> = {
  good: 200, // up to 5 fps
  poor: 1_000, // 1 fps
  bad: 5_000, // thumbnail every 5s
  very_bad: Number.POSITIVE_INFINITY,
};

export interface ClientLinkMetrics {
  downlinkMbps: number | null;
  rttMs: number | null;
  reportedQuality: SchedulerQuality | 'offline' | null;
  updatedAt: number;
}

export interface VideoFramePayload {
  droneId: string;
  streamId?: string;
  capturedAt: number;
  frameId?: string;
  data?: string;
  thumbnailData?: string;
  width?: number;
  height?: number;
  variant?: 'full' | 'thumbnail' | 'still';
}

export interface LiveTelemetryPayload {
  droneId: string;
  capturedAt: number;
  receivedAt: number;
  fields: Record<string, TelemetryValue>;
  position?: { lat: number; lng: number; headingDeg?: number };
  camera?: DroneCameraView;
}

export interface SchedulableSocketLike {
  id: string;
  connected?: boolean;
  data: {
    incidentId?: string;
    participantId?: string;
    role?: string;
  };
  conn?: { writeBuffer?: unknown[] } | object;
  volatile?: {
    emit(event: string, ...args: unknown[]): unknown;
  };
  emit(event: string, ...args: unknown[]): unknown;
  /** Socket.IO room set. When present, video is sent only to joined stream rooms. */
  rooms?: { has(room: string): boolean };
}

interface ScheduledItem {
  id: string;
  priority: Priority;
  eventName: string;
  payload: unknown;
  byteSize: number;
  enqueuedAt: number;
  coalesceKey?: string;
  thinnedSeq?: number;
  isVideoFrame?: boolean;
  videoDroneId?: string;
  isStillRequest?: boolean;
}

interface PendingP0Entry {
  item: ScheduledItem;
  sentAt: number;
  attempts: number;
}

interface SocketQueueState {
  socket: SchedulableSocketLike;
  incidentId: string;
  participantId: string;
  role: string;
  metrics: ClientLinkMetrics;
  queues: Record<Priority, ScheduledItem[]>;
  queuedBytesByPriority: Record<Priority, number>;
  inFlightP0: Map<string, PendingP0Entry>;
  pendingThinnedSeqs: Set<number>;
  lastVideoSentAt: Map<string, number>;
  videoSendTimestamps: number[];
  videoFramesSent: number;
  pausedNoticeSentForDrone: Set<string>;
  droppedFrames: number;
  coalescedItems: number;
  sentItems: number;
  sentBytes: number;
}

export interface SocketSchedulerStats {
  socketId: string;
  incidentId: string;
  participantId: string;
  role: string;
  quality: SchedulerQuality;
  downlinkMbps: number | null;
  rttMs: number | null;
  tickBudgetBytes: number;
  writeBufferLength: number;
  queuedBytesByPriority: Record<Priority, number>;
  queuedCountsByPriority: Record<Priority, number>;
  pendingP0Acks: number;
  droppedFrames: number;
  coalescedItems: number;
  sentItems: number;
  sentBytes: number;
  videoFramesSent: number;
  recentVideoFps: number;
  videoMode: VideoAdaptationMode;
}

export interface PrioritySchedulerOptions {
  tickMs?: number;
  p0RetryIntervalMs?: number;
  now?: () => number;
  autoStart?: boolean;
}

function emptyPriorityNumberRecord(): Record<Priority, number> {
  return {
    [Priority.P0]: 0,
    [Priority.P1]: 0,
    [Priority.P2]: 0,
    [Priority.P3]: 0,
    [Priority.P4]: 0,
    [Priority.P5]: 0,
  };
}

function emptyPriorityQueues(): Record<Priority, ScheduledItem[]> {
  return {
    [Priority.P0]: [],
    [Priority.P1]: [],
    [Priority.P2]: [],
    [Priority.P3]: [],
    [Priority.P4]: [],
    [Priority.P5]: [],
  };
}

export function estimateJsonBytes(payload: unknown): number {
  try {
    const serialized = JSON.stringify(payload);
    return serialized ? Buffer.byteLength(serialized, 'utf8') : 0;
  } catch {
    return 0;
  }
}

export function getWriteBufferLength(socket: SchedulableSocketLike): number {
  const conn = socket.conn as { writeBuffer?: unknown[] } | undefined;
  const buf = conn?.writeBuffer;
  return Array.isArray(buf) ? buf.length : 0;
}

export function resolveEffectiveQuality(
  metrics: ClientLinkMetrics,
  writeBufferLength: number,
): SchedulerQuality {
  if (
    metrics.reportedQuality === 'very_bad' ||
    writeBufferLength >= WRITE_BUFFER_PAUSE_WATERMARK ||
    (metrics.rttMs !== null && metrics.rttMs >= 2_500) ||
    (metrics.downlinkMbps !== null && metrics.downlinkMbps < 0.05)
  ) {
    return 'very_bad';
  }
  if (
    metrics.reportedQuality === 'bad' ||
    writeBufferLength >= WRITE_BUFFER_HIGH_WATERMARK ||
    (metrics.rttMs !== null && metrics.rttMs >= 1_000) ||
    (metrics.downlinkMbps !== null && metrics.downlinkMbps < 0.15)
  ) {
    return 'bad';
  }
  if (
    metrics.reportedQuality === 'poor' ||
    writeBufferLength >= 4 ||
    (metrics.rttMs !== null && metrics.rttMs >= 350) ||
    (metrics.downlinkMbps !== null && metrics.downlinkMbps < 1.0)
  ) {
    return 'poor';
  }
  return 'good';
}

export function videoModeForQuality(quality: SchedulerQuality): VideoAdaptationMode {
  switch (quality) {
    case 'good':
      return '5fps';
    case 'poor':
      return '1fps';
    case 'bad':
      return 'thumbnail_5s';
    case 'very_bad':
      return 'paused';
  }
}

export function computeTickBudgetBytes(
  metrics: ClientLinkMetrics,
  writeBufferLength: number,
  tickMs: number = SCHEDULER_TICK_MS,
): number {
  if (
    writeBufferLength >= WRITE_BUFFER_PAUSE_WATERMARK ||
    (metrics.downlinkMbps !== null && metrics.downlinkMbps <= 0)
  ) {
    return 0;
  }

  const effectiveMbps = metrics.downlinkMbps ?? DEFAULT_DOWNLINK_MBPS;
  const bytesPerSec = Math.max(0.01, effectiveMbps) * (1_000_000 / 8);
  const rawTickBytes = Math.floor((bytesPerSec * tickMs) / 1_000);
  const bufferScale =
    writeBufferLength > 0
      ? Math.max(0.1, 1 - writeBufferLength / WRITE_BUFFER_SCALE_DENOMINATOR)
      : 1;
  const scaled = Math.floor(rawTickBytes * bufferScale);
  return Math.min(MAX_TICK_BUDGET_BYTES, Math.max(MIN_ACTIVE_TICK_BUDGET_BYTES, scaled));
}

function resolveCoalesceMetadata(
  event: IncidentEvent,
  priority: Priority,
): {
  coalesceKey?: string;
  isVideoFrame?: boolean;
  videoDroneId?: string;
} {
  if (priority === Priority.P2 && event.type === 'position.sampled') {
    const subject =
      'participantId' in event.payload
        ? `p:${event.payload.participantId}`
        : `d:${event.payload.droneId}`;
    return { coalesceKey: `position:${subject}` };
  }
  if (priority === Priority.P3 && event.type === 'drone.telemetry.sampled') {
    return { coalesceKey: `telemetry:${event.payload.droneId}` };
  }
  if (priority === Priority.P5 && event.type === 'drone.stream.state') {
    const streamId = event.payload.streamId;
    return {
      coalesceKey: `video-state:${event.payload.droneId}${streamId ? `:${streamId}` : ''}`,
      isVideoFrame: true,
      videoDroneId: event.payload.droneId,
    };
  }
  return {};
}

export class PrioritySendScheduler {
  private readonly sockets = new Map<string, SocketQueueState>();
  private readonly latestVideoFrames = new Map<string, VideoFramePayload>();
  private readonly tickMs: number;
  private readonly p0RetryIntervalMs: number;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: PrioritySchedulerOptions = {}) {
    this.tickMs = options.tickMs ?? SCHEDULER_TICK_MS;
    this.p0RetryIntervalMs = options.p0RetryIntervalMs ?? P0_RETRY_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    if (options.autoStart ?? true) {
      this.start();
    }
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      this.tick();
    }, this.tickMs);
  }

  close(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const state of this.sockets.values()) {
      for (const priority of PRIORITY_ORDER) {
        state.queues[priority] = [];
        state.queuedBytesByPriority[priority] = 0;
      }
      state.inFlightP0.clear();
      state.pendingThinnedSeqs.clear();
    }
    this.sockets.clear();
    this.latestVideoFrames.clear();
  }

  registerSocket(socket: SchedulableSocketLike): void {
    const incidentId = socket.data.incidentId ?? '';
    const participantId = socket.data.participantId ?? '';
    const role = socket.data.role ?? 'field';

    this.sockets.set(socket.id, {
      socket,
      incidentId,
      participantId,
      role,
      metrics: {
        downlinkMbps: null,
        rttMs: null,
        reportedQuality: null,
        updatedAt: this.now(),
      },
      queues: emptyPriorityQueues(),
      queuedBytesByPriority: emptyPriorityNumberRecord(),
      inFlightP0: new Map(),
      pendingThinnedSeqs: new Set(),
      lastVideoSentAt: new Map(),
      videoSendTimestamps: [],
      videoFramesSent: 0,
      pausedNoticeSentForDrone: new Set(),
      droppedFrames: 0,
      coalescedItems: 0,
      sentItems: 0,
      sentBytes: 0,
    });
  }

  unregisterSocket(socketId: string): void {
    this.sockets.delete(socketId);
  }

  updateRole(socketId: string, role: string): void {
    const state = this.sockets.get(socketId);
    if (state) {
      state.role = role;
    }
  }

  updateClientMetrics(
    socketId: string,
    update: {
      downlinkMbps?: number | null;
      rttMs?: number | null;
      quality?: SchedulerQuality | 'offline' | null;
    },
  ): void {
    const state = this.sockets.get(socketId);
    if (!state) return;

    if (update.downlinkMbps !== undefined) {
      state.metrics.downlinkMbps = update.downlinkMbps;
    }
    if (update.rttMs !== undefined) {
      state.metrics.rttMs = update.rttMs;
    }
    if (update.quality !== undefined) {
      state.metrics.reportedQuality = update.quality;
    }
    state.metrics.updatedAt = this.now();

    const effective = resolveEffectiveQuality(state.metrics, getWriteBufferLength(state.socket));
    if (effective !== 'very_bad') {
      state.pausedNoticeSentForDrone.clear();
    }
  }

  ackP0(socketId: string, itemId: string): void {
    const state = this.sockets.get(socketId);
    if (!state) return;
    const entry = state.inFlightP0.get(itemId);
    if (!entry) return;
    state.inFlightP0.delete(itemId);
    state.queuedBytesByPriority[Priority.P0] = Math.max(
      0,
      state.queuedBytesByPriority[Priority.P0] - entry.item.byteSize,
    );
  }

  enqueueIncidentEvent(event: IncidentEvent, targetSocketId?: string): void {
    const priority = priorityOf(event);
    const { coalesceKey, isVideoFrame, videoDroneId } = resolveCoalesceMetadata(event, priority);
    const byteSize = estimateJsonBytes(event);

    for (const state of this.sockets.values()) {
      if (targetSocketId && state.socket.id !== targetSocketId) continue;
      if (!targetSocketId && state.incidentId !== event.incidentId) continue;
      // Private messages reach only their audience: everyone else is told the
      // seq is skipped, before any later event can arrive.
      const viewer = (state.socket.data as { participantId?: unknown } | undefined)?.participantId;
      if (!eventVisibleTo(event, typeof viewer === 'string' ? viewer : undefined)) {
        state.pendingThinnedSeqs.add(event.seq);
        this.flushPendingThinned(state);
        continue;
      }

      this.enqueueForSocket(state, {
        id: `${event.incidentId}:${event.seq}:${randomUUID()}`,
        priority,
        eventName: 'incident-event',
        payload: event,
        byteSize,
        enqueuedAt: this.now(),
        coalesceKey,
        thinnedSeq: event.seq,
        isVideoFrame,
        videoDroneId,
      });
    }
  }

  enqueueVideoFrame(
    incidentId: string,
    frame: VideoFramePayload,
    options?: { targetSocketId?: string; forceStill?: boolean },
  ): void {
    this.latestVideoFrames.set(`${incidentId}:${frame.droneId}`, frame);
    if (frame.streamId) {
      this.latestVideoFrames.set(`${incidentId}:${frame.droneId}:${frame.streamId}`, frame);
    }
    const room = frame.streamId
      ? droneStreamRoom(incidentId, frame.droneId, frame.streamId)
      : undefined;

    for (const state of this.sockets.values()) {
      if (options?.targetSocketId && state.socket.id !== options.targetSocketId) continue;
      if (!options?.targetSocketId && state.incidentId !== incidentId) continue;
      if (room && !options?.targetSocketId && state.socket.rooms && !state.socket.rooms.has(room)) {
        continue;
      }

      const quality = resolveEffectiveQuality(state.metrics, getWriteBufferLength(state.socket));
      if (quality === 'very_bad' && !options?.forceStill) {
        state.droppedFrames += 1;
        if (!state.pausedNoticeSentForDrone.has(frame.droneId)) {
          state.pausedNoticeSentForDrone.add(frame.droneId);
          this.enqueueForSocket(state, {
            id: `video-paused:${frame.droneId}:${randomUUID()}`,
            priority: Priority.P1,
            eventName: 'drone.video.paused',
            payload: {
              droneId: frame.droneId,
              message: VIDEO_PAUSED_MESSAGE,
              canRequestStill: true,
            },
            byteSize: estimateJsonBytes({
              droneId: frame.droneId,
              message: VIDEO_PAUSED_MESSAGE,
              canRequestStill: true,
            }),
            enqueuedAt: this.now(),
          });
        }
        continue;
      }

      const outgoingFrame: VideoFramePayload = options?.forceStill
        ? {
            ...frame,
            variant: 'still',
            data: frame.thumbnailData ?? frame.data,
          }
        : quality === 'bad'
          ? {
              ...frame,
              variant: 'thumbnail',
              data: frame.thumbnailData ?? frame.data,
            }
          : {
              ...frame,
              variant: frame.variant ?? 'full',
            };

      this.enqueueForSocket(state, {
        id: `video:${frame.droneId}:${randomUUID()}`,
        priority: Priority.P5,
        eventName: 'drone.video.frame',
        payload: outgoingFrame,
        byteSize: estimateJsonBytes(outgoingFrame),
        enqueuedAt: this.now(),
        coalesceKey: `video-frame:${frame.droneId}${frame.streamId ? `:${frame.streamId}` : ''}`,
        isVideoFrame: true,
        videoDroneId: frame.droneId,
        isStillRequest: Boolean(options?.forceStill),
      });
    }
  }

  enqueueLiveTelemetry(incidentId: string, payload: LiveTelemetryPayload): void {
    const byteSize = estimateJsonBytes(payload);
    for (const state of this.sockets.values()) {
      if (state.incidentId !== incidentId) continue;
      this.enqueueForSocket(state, {
        id: `live-telemetry:${payload.droneId}:${randomUUID()}`,
        priority: Priority.P3,
        eventName: 'drone.telemetry.live',
        payload,
        byteSize,
        enqueuedAt: this.now(),
        coalesceKey: `telemetry-live:${payload.droneId}`,
      });
    }
  }

  /**
   * Push a participant's latest sample to everyone else in the incident on P2.
   * Coalesced per participant: a slow viewer only ever gets the newest point.
   */
  enqueueLivePosition(
    incidentId: string,
    payload: { participantId: string } & Record<string, unknown>,
    excludeSocketId?: string,
  ): void {
    const byteSize = estimateJsonBytes(payload);
    for (const state of this.sockets.values()) {
      if (state.incidentId !== incidentId) continue;
      if (excludeSocketId && state.socket.id === excludeSocketId) continue;
      this.enqueueForSocket(state, {
        id: `live-position:${payload.participantId}:${randomUUID()}`,
        priority: Priority.P2,
        eventName: 'participant.position.live',
        payload,
        byteSize,
        enqueuedAt: this.now(),
        coalesceKey: `position-live:${payload.participantId}`,
      });
    }
  }

  deliverCachedFrame(socketId: string, droneId: string, streamId: string): boolean {
    const state = this.sockets.get(socketId);
    if (!state) return false;
    const latest = this.latestVideoFrames.get(`${state.incidentId}:${droneId}:${streamId}`);
    if (!latest) return false;
    this.enqueueVideoFrame(state.incidentId, latest, { targetSocketId: socketId });
    return true;
  }

  requestVideoStill(socketId: string, droneId: string): boolean {
    const state = this.sockets.get(socketId);
    if (!state) return false;
    const latest = this.latestVideoFrames.get(`${state.incidentId}:${droneId}`);
    if (!latest) return false;

    this.enqueueVideoFrame(state.incidentId, latest, {
      targetSocketId: socketId,
      forceStill: true,
    });
    return true;
  }

  enqueueCustomItem(
    socketId: string,
    input: {
      priority: Priority;
      eventName: string;
      payload: unknown;
      coalesceKey?: string;
      isVideoFrame?: boolean;
      videoDroneId?: string;
      isStillRequest?: boolean;
    },
  ): void {
    const state = this.sockets.get(socketId);
    if (!state) return;

    this.enqueueForSocket(state, {
      id: `${input.eventName}:${randomUUID()}`,
      priority: input.priority,
      eventName: input.eventName,
      payload: input.payload,
      byteSize: estimateJsonBytes(input.payload),
      enqueuedAt: this.now(),
      coalesceKey: input.coalesceKey,
      isVideoFrame: input.isVideoFrame,
      videoDroneId: input.videoDroneId,
      isStillRequest: input.isStillRequest,
    });
  }

  tick(): void {
    const currentTime = this.now();
    for (const state of this.sockets.values()) {
      if (state.socket.connected === false) continue;
      this.drainSocket(state, currentTime);
    }
  }

  getSocketStats(socketId: string): SocketSchedulerStats | undefined {
    const state = this.sockets.get(socketId);
    return state ? this.buildStats(state) : undefined;
  }

  getIncidentStats(incidentId: string): SocketSchedulerStats[] {
    const result: SocketSchedulerStats[] = [];
    for (const state of this.sockets.values()) {
      if (state.incidentId === incidentId) {
        result.push(this.buildStats(state));
      }
    }
    return result;
  }

  getAllStats(): SocketSchedulerStats[] {
    return Array.from(this.sockets.values(), (state) => this.buildStats(state));
  }

  private enqueueForSocket(state: SocketQueueState, item: ScheduledItem): void {
    const queue = state.queues[item.priority];

    if (item.priority !== Priority.P0 && item.coalesceKey) {
      const existingIndex = queue.findIndex((queued) => queued.coalesceKey === item.coalesceKey);
      if (existingIndex !== -1) {
        const previous = queue[existingIndex]!;
        queue[existingIndex] = item;
        state.queuedBytesByPriority[item.priority] = Math.max(
          0,
          state.queuedBytesByPriority[item.priority] - previous.byteSize + item.byteSize,
        );
        state.coalescedItems += 1;
        if (item.isVideoFrame) {
          state.droppedFrames += 1;
        }
        if (previous.thinnedSeq !== undefined) {
          state.pendingThinnedSeqs.add(previous.thinnedSeq);
        }
        return;
      }
    }

    queue.push(item);
    state.queuedBytesByPriority[item.priority] += item.byteSize;
  }

  private drainSocket(state: SocketQueueState, currentTime: number): void {
    const writeBufferLength = getWriteBufferLength(state.socket);
    const quality = resolveEffectiveQuality(state.metrics, writeBufferLength);
    let remainingBudget = computeTickBudgetBytes(state.metrics, writeBufferLength, this.tickMs);

    // 1. Re-send any unacked P0 entries whose retry interval elapsed (never dropped or budgeted out)
    for (const entry of state.inFlightP0.values()) {
      if (currentTime - entry.sentAt >= this.p0RetryIntervalMs) {
        entry.sentAt = currentTime;
        entry.attempts += 1;
        this.emitP0(state, entry.item);
        remainingBudget = Math.max(0, remainingBudget - entry.item.byteSize);
      }
    }

    // 2. Drain newly queued P0 items unconditionally (never dropped or coalesced)
    const p0Queue = state.queues[Priority.P0];
    while (p0Queue.length > 0) {
      const item = p0Queue.shift()!;
      state.inFlightP0.set(item.id, { item, sentAt: currentTime, attempts: 1 });
      this.emitP0(state, item);
      state.sentItems += 1;
      state.sentBytes += item.byteSize;
      remainingBudget = Math.max(0, remainingBudget - item.byteSize);
    }

    // 3. Drain P1..P4 in priority order within remaining byte budget
    for (const priority of [Priority.P1, Priority.P2, Priority.P3, Priority.P4] as const) {
      const queue = state.queues[priority];
      while (queue.length > 0) {
        const head = queue[0]!;
        if (head.byteSize > remainingBudget) {
          break;
        }
        queue.shift();
        state.queuedBytesByPriority[priority] = Math.max(
          0,
          state.queuedBytesByPriority[priority] - head.byteSize,
        );
        this.flushPendingThinned(state);
        state.socket.emit(head.eventName, head.payload);
        state.sentItems += 1;
        state.sentBytes += head.byteSize;
        remainingBudget -= head.byteSize;
      }
    }

    // 4. Drain P5 (video frames) with socket.volatile and per-client adaptive cadence
    const p5Queue = state.queues[Priority.P5];
    if (p5Queue.length === 0) return;

    const higherPriorityBacklogged =
      p0Queue.length > 0 ||
      [Priority.P1, Priority.P2, Priority.P3, Priority.P4].some((p) => state.queues[p].length > 0);
    const minFrameIntervalMs = VIDEO_INTERVAL_MS[quality];
    let index = 0;
    while (index < p5Queue.length) {
      const item = p5Queue[index]!;
      const droneKey = item.videoDroneId ?? item.id;

      if (
        !item.isStillRequest &&
        (quality === 'very_bad' ||
          higherPriorityBacklogged ||
          writeBufferLength >= WRITE_BUFFER_HIGH_WATERMARK ||
          item.byteSize > remainingBudget)
      ) {
        p5Queue.splice(index, 1);
        state.queuedBytesByPriority[Priority.P5] = Math.max(
          0,
          state.queuedBytesByPriority[Priority.P5] - item.byteSize,
        );
        state.droppedFrames += 1;
        if (item.thinnedSeq !== undefined) {
          state.pendingThinnedSeqs.add(item.thinnedSeq);
        }
        continue;
      }

      const lastSent = state.lastVideoSentAt.get(droneKey);
      if (
        !item.isStillRequest &&
        lastSent !== undefined &&
        currentTime - lastSent < minFrameIntervalMs
      ) {
        index += 1;
        continue;
      }

      p5Queue.splice(index, 1);
      state.queuedBytesByPriority[Priority.P5] = Math.max(
        0,
        state.queuedBytesByPriority[Priority.P5] - item.byteSize,
      );
      this.flushPendingThinned(state);
      const emitter = state.socket.volatile ?? state.socket;
      emitter.emit(item.eventName, item.payload);
      state.lastVideoSentAt.set(droneKey, currentTime);
      state.videoFramesSent += 1;
      state.videoSendTimestamps.push(currentTime);
      const videoCutoff = currentTime - 5_000;
      while (state.videoSendTimestamps.length > 0 && state.videoSendTimestamps[0]! < videoCutoff) {
        state.videoSendTimestamps.shift();
      }
      state.sentItems += 1;
      state.sentBytes += item.byteSize;
      remainingBudget -= item.byteSize;
    }
  }

  private emitP0(state: SocketQueueState, item: ScheduledItem): void {
    state.socket.emit(item.eventName, item.payload, () => {
      this.ackP0(state.socket.id, item.id);
    });
  }

  private flushPendingThinned(state: SocketQueueState): void {
    if (state.pendingThinnedSeqs.size === 0) return;
    const seqs = Array.from(state.pendingThinnedSeqs).sort((a, b) => a - b);
    state.pendingThinnedSeqs.clear();
    state.socket.emit('incident-event.thinned', { seqs });
  }

  private buildStats(state: SocketQueueState): SocketSchedulerStats {
    const now = this.now();
    const writeBufferLength = getWriteBufferLength(state.socket);
    const quality = resolveEffectiveQuality(state.metrics, writeBufferLength);
    const fpsWindowMs = 3_000;
    const recentFrames = state.videoSendTimestamps.filter((ts) => ts >= now - fpsWindowMs).length;
    return {
      socketId: state.socket.id,
      incidentId: state.incidentId,
      participantId: state.participantId,
      role: state.role,
      quality,
      downlinkMbps: state.metrics.downlinkMbps,
      rttMs: state.metrics.rttMs,
      tickBudgetBytes: computeTickBudgetBytes(state.metrics, writeBufferLength, this.tickMs),
      writeBufferLength,
      queuedBytesByPriority: { ...state.queuedBytesByPriority },
      queuedCountsByPriority: {
        [Priority.P0]: state.queues[Priority.P0].length + state.inFlightP0.size,
        [Priority.P1]: state.queues[Priority.P1].length,
        [Priority.P2]: state.queues[Priority.P2].length,
        [Priority.P3]: state.queues[Priority.P3].length,
        [Priority.P4]: state.queues[Priority.P4].length,
        [Priority.P5]: state.queues[Priority.P5].length,
      },
      pendingP0Acks: state.inFlightP0.size,
      droppedFrames: state.droppedFrames,
      coalescedItems: state.coalescedItems,
      sentItems: state.sentItems,
      sentBytes: state.sentBytes,
      videoFramesSent: state.videoFramesSent,
      recentVideoFps: Math.round((recentFrames / (fpsWindowMs / 1_000)) * 100) / 100,
      videoMode: videoModeForQuality(quality),
    };
  }
}
