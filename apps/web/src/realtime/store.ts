import {
  GapError,
  createInitialState,
  reduce,
  type DroneCameraView,
  type IncidentEvent,
  type IncidentState,
  type Message,
  type SocketCommandType,
  type TelemetryValue,
} from '@lir/shared';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { OutboxCommand } from './outbox';
import type { ConnectionQuality } from './quality';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';
export type CommandDeliveryStatus = 'sending' | 'sent';

export interface PresenceDeltaItem {
  participantId: string;
  presence: 'connected' | 'disconnected';
  lastSeenAt: number;
  battery?: number;
  charging?: boolean;
  networkType?: string;
  visibility?: 'visible' | 'hidden';
}

export interface TrackedCommand {
  clientId: string;
  type: SocketCommandType;
  payload: unknown;
  createdAt: number;
  status: CommandDeliveryStatus;
  seq?: number;
}

export interface GapRange {
  expectedSeq: number;
  actualSeq: number;
}

export interface ReceivedVideoFrameState {
  droneId: string;
  streamId?: string;
  capturedAt: number;
  receivedAt: number;
  frameId?: string;
  variant?: 'full' | 'thumbnail' | 'still';
  data?: string;
  frameCount: number;
  recentArrivalTimes: number[];
}

const VIDEO_FPS_WINDOW_MS = 3_000;
const TRAIL_KEEP_MS = 120_000;
const TRAIL_MAX_POINTS = 240;

export interface DroneTrailPoint {
  lat: number;
  lng: number;
  capturedAt: number;
}

function appendTrail(
  points: DroneTrailPoint[] | undefined,
  point: DroneTrailPoint,
): DroneTrailPoint[] {
  const cutoff = point.capturedAt - TRAIL_KEEP_MS;
  const next = (points ?? []).filter((item) => item.capturedAt >= cutoff);
  const last = next[next.length - 1];
  if (last && last.lat === point.lat && last.lng === point.lng) {
    next[next.length - 1] = point;
    return next;
  }
  next.push(point);
  return next.length > TRAIL_MAX_POINTS ? next.slice(next.length - TRAIL_MAX_POINTS) : next;
}

function trailFromEvent(
  event: IncidentEvent,
  trails: Record<string, DroneTrailPoint[]>,
): Record<string, DroneTrailPoint[]> {
  if (event.type !== 'position.sampled' || !('droneId' in event.payload)) return trails;
  const { droneId, lat, lng, capturedAt } = event.payload;
  return {
    ...trails,
    [droneId]: appendTrail(trails[droneId], { lat, lng, capturedAt }),
  };
}

export const PERSON_TRAIL_KEEP_MS = 5 * 60_000;
const PERSON_TRAIL_MAX_POINTS = 400;

export interface LiveParticipantPosition {
  participantId: string;
  lat: number;
  lng: number;
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  source?: 'gps' | 'manual';
  capturedAt: number;
  receivedAt: number;
}

/** Insert by capture time so a backfilled offline track lands in the gap it covers. */
export function insertPersonTrail(
  points: DroneTrailPoint[] | undefined,
  point: DroneTrailPoint,
  newestCapturedAt: number = point.capturedAt,
): DroneTrailPoint[] {
  const cutoff = Math.max(newestCapturedAt, point.capturedAt) - PERSON_TRAIL_KEEP_MS;
  const next = (points ?? []).filter((item) => item.capturedAt >= cutoff);
  if (point.capturedAt < cutoff) return next;
  if (next.some((item) => item.capturedAt === point.capturedAt)) return next;
  let index = next.length;
  while (index > 0 && next[index - 1]!.capturedAt > point.capturedAt) index -= 1;
  next.splice(index, 0, point);
  return next.length > PERSON_TRAIL_MAX_POINTS
    ? next.slice(next.length - PERSON_TRAIL_MAX_POINTS)
    : next;
}

function personTrailFromEvent(
  event: IncidentEvent,
  trails: Record<string, DroneTrailPoint[]>,
): Record<string, DroneTrailPoint[]> {
  if (event.type !== 'position.sampled' || !('participantId' in event.payload)) return trails;
  if (event.payload.source === 'manual') return trails;
  const { participantId, lat, lng, capturedAt } = event.payload;
  const existing = trails[participantId];
  return {
    ...trails,
    [participantId]: insertPersonTrail(
      existing,
      { lat, lng, capturedAt },
      existing?.at(-1)?.capturedAt,
    ),
  };
}

export interface RealtimeStoreState {
  incidentId: string | null;
  incidentState: IncidentState;
  connectionState: ConnectionState;
  connectionTouched: boolean;
  quality: ConnectionQuality;
  rttMs: number | null;
  downlinkMbps: number | null;
  clockOffsetMs: number;
  lastEventAt: number | null;
  outbox: OutboxCommand[];
  commandStatuses: Record<string, TrackedCommand>;
  presenceMeta: Record<string, PresenceDeltaItem>;
  droneTrails: Record<string, DroneTrailPoint[]>;
  /** Last five minutes of each participant's GPS track (manual fixes excluded). */
  personTrails: Record<string, DroneTrailPoint[]>;
  applyLivePosition: (position: LiveParticipantPosition) => void;
  reset: (incidentId?: string | null) => void;
  setConnectionState: (connectionState: ConnectionState, quality?: ConnectionQuality) => void;
  setNetworkMetrics: (metrics: {
    quality: ConnectionQuality;
    rttMs: number | null;
    downlinkMbps: number | null;
    clockOffsetMs: number;
  }) => void;
  applySnapshot: (state: IncidentState, lastSeq: number) => void;
  applyEvent: (
    event: IncidentEvent,
    options?: { thinnedSeqs?: Set<number> },
  ) => { gap: GapRange | null };
  applyEventsBatch: (
    events: IncidentEvent[],
    options?: { thinnedSeqs?: Set<number> },
  ) => { gap: GapRange | null };
  applyPresenceDeltas: (deltas: PresenceDeltaItem[]) => void;
  applyLiveTelemetry: (payload: {
    droneId: string;
    capturedAt: number;
    receivedAt: number;
    fields: Record<string, TelemetryValue>;
    position?: { lat: number; lng: number; headingDeg?: number };
    camera?: DroneCameraView;
  }) => void;
  pausedVideoByDrone: Record<string, { message: string; canRequestStill: boolean }>;
  /**
   * Urgent orders pushed ahead of the event stream (on reconnect, and on
   * escalation), so the takeover shows before any backlog is applied.
   */
  pendingUrgent: Record<string, Message>;
  /** Bumped each time an urgent order is pushed again (escalation). */
  urgentNudge: number;
  addPendingUrgent: (messages: Message[], escalated: boolean) => void;
  videoFramesByDrone: Record<string, ReceivedVideoFrameState>;
  videoFramesByStream: Record<string, ReceivedVideoFrameState>;
  setVideoPaused: (
    droneId: string,
    paused: { message: string; canRequestStill: boolean } | null,
  ) => void;
  recordVideoFrame: (
    frame: {
      droneId: string;
      capturedAt?: number;
      streamId?: string;
      frameId?: string;
      variant?: 'full' | 'thumbnail' | 'still';
      data?: string;
    },
    receivedAt?: number,
  ) => void;
  setOutbox: (commands: OutboxCommand[]) => void;
  markCommandSending: (command: OutboxCommand) => void;
  markCommandSent: (clientId: string, seq: number) => void;
}

/**
 * Seqs the server told us it will not send (thinned positions, messages for
 * other people) are skipped instead of being treated as a gap.
 */
function skipThinned(current: IncidentState, seq: number, thinnedSeqs?: Set<number>): IncidentState {
  if (!thinnedSeqs || seq <= current.lastSeq + 1) return current;
  for (let missing = current.lastSeq + 1; missing < seq; missing += 1) {
    if (!thinnedSeqs.has(missing)) return current;
  }
  for (let missing = current.lastSeq + 1; missing < seq; missing += 1) thinnedSeqs.delete(missing);
  return { ...current, lastSeq: seq - 1 };
}

function defaultQualityForConnection(connectionState: ConnectionState): ConnectionQuality {
  switch (connectionState) {
    case 'offline':
      return 'offline';
    case 'reconnecting':
      return 'bad';
    case 'connecting':
      return 'poor';
    case 'connected':
      return 'good';
  }
}

export function createRealtimeStore() {
  return createStore<RealtimeStoreState>((set, get) => ({
    incidentId: null,
    incidentState: createInitialState(),
    connectionState: 'offline',
    connectionTouched: false,
    quality: 'offline',
    rttMs: null,
    downlinkMbps: null,
    clockOffsetMs: 0,
    lastEventAt: null,
    outbox: [],
    commandStatuses: {},
    presenceMeta: {},
    droneTrails: {},
    personTrails: {},
    pausedVideoByDrone: {},
    videoFramesByDrone: {},
    videoFramesByStream: {},
    pendingUrgent: {},
    urgentNudge: 0,

    addPendingUrgent: (messages, escalated) =>
      set((state) => {
        const next = { ...state.pendingUrgent };
        for (const message of messages) next[message.id] = message;
        return { pendingUrgent: next, ...(escalated ? { urgentNudge: state.urgentNudge + 1 } : {}) };
      }),

    reset: (incidentId = null) =>
      set({
        incidentId,
        incidentState: createInitialState(),
        connectionState: incidentId ? 'connecting' : 'offline',
        connectionTouched: Boolean(incidentId),
        quality: incidentId ? 'poor' : 'offline',
        rttMs: null,
        downlinkMbps: null,
        clockOffsetMs: 0,
        lastEventAt: null,
        outbox: [],
        commandStatuses: {},
        presenceMeta: {},
        droneTrails: {},
        personTrails: {},
        pausedVideoByDrone: {},
        videoFramesByDrone: {},
        videoFramesByStream: {},
        pendingUrgent: {},
        urgentNudge: 0,
      }),

    setConnectionState: (connectionState, quality) =>
      set({
        connectionState,
        connectionTouched: true,
        quality: quality ?? defaultQualityForConnection(connectionState),
      }),

    setNetworkMetrics: (metrics) => set(metrics),

    applySnapshot: (snapshotState, lastSeq) => {
      const normalized =
        snapshotState.lastSeq === lastSeq ? snapshotState : { ...snapshotState, lastSeq };
      set({
        incidentState: normalized,
        lastEventAt: Date.now(),
      });
    },

    setVideoPaused: (droneId, paused) =>
      set((state) => {
        const next = { ...state.pausedVideoByDrone };
        if (paused === null) {
          delete next[droneId];
        } else {
          next[droneId] = paused;
        }
        return { pausedVideoByDrone: next };
      }),

    recordVideoFrame: (frame, receivedAt = Date.now()) =>
      set((state) => {
        const prev = state.videoFramesByDrone[frame.droneId];
        const cutoff = receivedAt - VIDEO_FPS_WINDOW_MS;
        const recentArrivalTimes = [
          ...(prev?.recentArrivalTimes ?? []).filter((ts) => ts >= cutoff),
          receivedAt,
        ];
        const stored: ReceivedVideoFrameState = {
          droneId: frame.droneId,
          ...(frame.streamId ? { streamId: frame.streamId } : {}),
          capturedAt: typeof frame.capturedAt === 'number' ? frame.capturedAt : receivedAt,
          receivedAt,
          frameId: frame.frameId,
          variant: frame.variant,
          data: frame.data,
          frameCount: (prev?.frameCount ?? 0) + 1,
          recentArrivalTimes,
        };
        const streamKey = frame.streamId ? `${frame.droneId}:${frame.streamId}` : undefined;
        return {
          videoFramesByDrone: {
            ...state.videoFramesByDrone,
            [frame.droneId]: stored,
          },
          ...(streamKey
            ? {
                videoFramesByStream: {
                  ...state.videoFramesByStream,
                  [streamKey]: stored,
                },
              }
            : {}),
        };
      }),

    applyEvent: (event, options) => {
      const current = skipThinned(get().incidentState, event.seq, options?.thinnedSeqs);
      try {
        const next = reduce(current, event);
        if (next !== current) {
          set({
            incidentState: next,
            lastEventAt: Date.now(),
            droneTrails: trailFromEvent(event, get().droneTrails),
            personTrails: personTrailFromEvent(event, get().personTrails),
          });
        }
        return { gap: null };
      } catch (error) {
        if (error instanceof GapError) {
          return {
            gap: { expectedSeq: error.expectedSeq, actualSeq: error.actualSeq },
          };
        }
        throw error;
      }
    },

    applyEventsBatch: (events, options) => {
      let current = get().incidentState;
      let trails = get().droneTrails;
      let people = get().personTrails;
      let changed = false;
      for (const event of events) {
        current = skipThinned(current, event.seq, options?.thinnedSeqs);
        try {
          const next = reduce(current, event);
          if (next !== current) {
            current = next;
            changed = true;
            trails = trailFromEvent(event, trails);
            people = personTrailFromEvent(event, people);
          }
        } catch (error) {
          if (error instanceof GapError) {
            if (changed) {
              set({
                incidentState: current,
                lastEventAt: Date.now(),
                droneTrails: trails,
                personTrails: people,
              });
            }
            return {
              gap: { expectedSeq: error.expectedSeq, actualSeq: error.actualSeq },
            };
          }
          throw error;
        }
      }
      if (changed) {
        set({
          incidentState: current,
          lastEventAt: Date.now(),
          droneTrails: trails,
          personTrails: people,
        });
      }
      return { gap: null };
    },

    applyPresenceDeltas: (deltas) => {
      if (deltas.length === 0) return;
      set((state) => {
        const nextMeta = { ...state.presenceMeta };
        let nextParticipants = state.incidentState.participants;
        let participantsChanged = false;
        for (const delta of deltas) {
          nextMeta[delta.participantId] = delta;
          const existing = nextParticipants[delta.participantId];
          if (existing) {
            if (!participantsChanged) {
              nextParticipants = { ...nextParticipants };
              participantsChanged = true;
            }
            nextParticipants[delta.participantId] = {
              ...existing,
              presence: delta.presence,
              lastSeenAt: Math.max(existing.lastSeenAt, delta.lastSeenAt),
              ...(delta.battery !== undefined ? { battery: delta.battery } : {}),
            };
          }
        }
        return {
          incidentState: participantsChanged
            ? { ...state.incidentState, participants: nextParticipants }
            : state.incidentState,
          presenceMeta: nextMeta,
        };
      });
    },

    applyLivePosition: (position) =>
      set((state) => {
        const existing = state.incidentState.participants[position.participantId];
        if (!existing || existing.leftAt !== undefined) return state;
        const isNewer =
          !existing.position || position.capturedAt >= existing.position.capturedAt;
        const { participantId, ...rest } = position;
        return {
          incidentState: isNewer
            ? {
                ...state.incidentState,
                participants: {
                  ...state.incidentState.participants,
                  [participantId]: {
                    ...existing,
                    position: rest,
                    lastSeenAt: Math.max(existing.lastSeenAt, position.receivedAt),
                  },
                },
              }
            : state.incidentState,
          personTrails:
            position.source === 'manual'
              ? state.personTrails
              : {
                  ...state.personTrails,
                  [participantId]: insertPersonTrail(
                    state.personTrails[participantId],
                    { lat: position.lat, lng: position.lng, capturedAt: position.capturedAt },
                    state.personTrails[participantId]?.at(-1)?.capturedAt,
                  ),
                },
          lastEventAt: Date.now(),
        };
      }),

    applyLiveTelemetry: (payload) =>
      set((state) => {
        const existingDrone = state.incidentState.drones[payload.droneId];
        if (!existingDrone) return state;

        const nextTelemetry = { ...existingDrone.telemetry };
        for (const [key, fieldValue] of Object.entries(payload.fields)) {
          const prevField = nextTelemetry[key];
          if (!prevField || payload.capturedAt >= prevField.capturedAt) {
            nextTelemetry[key] = {
              ...fieldValue,
              capturedAt: payload.capturedAt,
              receivedAt: payload.receivedAt,
            };
          }
        }

        const nextPosition =
          payload.position &&
          (!existingDrone.position || payload.capturedAt >= existingDrone.position.capturedAt)
            ? {
                lat: payload.position.lat,
                lng: payload.position.lng,
                ...(payload.position.headingDeg !== undefined
                  ? { headingDeg: payload.position.headingDeg }
                  : {}),
                capturedAt: payload.capturedAt,
                receivedAt: payload.receivedAt,
              }
            : existingDrone.position;

        const nextCamera =
          payload.camera && payload.capturedAt >= (existingDrone.camera?.capturedAt ?? 0)
            ? {
                ...payload.camera,
                capturedAt: payload.capturedAt,
                receivedAt: payload.receivedAt,
              }
            : existingDrone.camera;

        return {
          incidentState: {
            ...state.incidentState,
            drones: {
              ...state.incidentState.drones,
              [payload.droneId]: {
                ...existingDrone,
                status: 'connected',
                lastTelemetryAt: Math.max(existingDrone.lastTelemetryAt, payload.capturedAt),
                telemetry: nextTelemetry,
                position: nextPosition,
                camera: nextCamera,
              },
            },
          },
          droneTrails: payload.position
            ? {
                ...state.droneTrails,
                [payload.droneId]: appendTrail(state.droneTrails[payload.droneId], {
                  lat: payload.position.lat,
                  lng: payload.position.lng,
                  capturedAt: payload.capturedAt,
                }),
              }
            : state.droneTrails,
          lastEventAt: Date.now(),
        };
      }),

    setOutbox: (commands) =>
      set((state) => {
        const nextStatuses: Record<string, TrackedCommand> = { ...state.commandStatuses };
        for (const cmd of commands) {
          if (nextStatuses[cmd.clientId]?.status !== 'sent') {
            nextStatuses[cmd.clientId] = {
              clientId: cmd.clientId,
              type: cmd.type,
              payload: cmd.payload,
              createdAt: cmd.createdAt,
              status: 'sending',
            };
          }
        }
        return { outbox: commands, commandStatuses: nextStatuses };
      }),

    markCommandSending: (command) =>
      set((state) => {
        const alreadyQueued = state.outbox.some((item) => item.clientId === command.clientId);
        return {
          outbox: alreadyQueued ? state.outbox : [...state.outbox, command],
          commandStatuses: {
            ...state.commandStatuses,
            [command.clientId]: {
              clientId: command.clientId,
              type: command.type,
              payload: command.payload,
              createdAt: command.createdAt,
              status: 'sending',
            },
          },
        };
      }),

    markCommandSent: (clientId, seq) =>
      set((state) => {
        const existing = state.commandStatuses[clientId];
        return {
          outbox: state.outbox.filter((item) => item.clientId !== clientId),
          commandStatuses: existing
            ? {
                ...state.commandStatuses,
                [clientId]: {
                  ...existing,
                  status: 'sent',
                  seq,
                },
              }
            : state.commandStatuses,
        };
      }),
  }));
}

export type RealtimeStoreApi = ReturnType<typeof createRealtimeStore>;

export const realtimeStore = createRealtimeStore();

export function useRealtimeStore<T>(selector: (state: RealtimeStoreState) => T): T {
  return useStore(realtimeStore, selector);
}
