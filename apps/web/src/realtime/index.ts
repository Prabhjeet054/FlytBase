import { io } from 'socket.io-client';
import { API_BASE_URL } from '../api';

export {
  HEARTBEAT_INTERVAL_MS,
  RECONNECT_INITIAL_DELAY_MS,
  RECONNECT_JITTER_FACTOR,
  RECONNECT_MAX_DELAY_MS,
  RealtimeClient,
  computeReconnectDelayMs,
} from './RealtimeClient';
export type {
  HeartbeatPayload,
  RealtimeClientOptions,
  RealtimeSocketLike,
  SocketFactory,
} from './RealtimeClient';
export {
  CLOCK_SYNC_CONNECT_SAMPLES,
  CLOCK_SYNC_INTERVAL_MS,
  CLOCK_SYNC_MAX_SAMPLES,
  ClockSyncTracker,
  computeClockOffset,
  computeClockSample,
  getClockOffsetMs,
  resetClockSync,
  serverNow,
  setClockOffsetMs,
} from './clock';
export type { ClockSample } from './clock';
export { OutboxStore } from './outbox';
export type { OutboxCommand, OutboxStorage } from './outbox';
export { ConnectionQualityTracker, estimatePayloadBytes, getNavigatorConnection } from './quality';
export type { ConnectionQuality, NetworkInformationLike } from './quality';
export {
  PERSON_TRAIL_KEEP_MS,
  createRealtimeStore,
  insertPersonTrail,
  realtimeStore,
  useRealtimeStore,
} from './store';
export type {
  CommandDeliveryStatus,
  ConnectionState,
  GapRange,
  LiveParticipantPosition,
  PresenceDeltaItem,
  RealtimeStoreApi,
  RealtimeStoreState,
  TrackedCommand,
} from './store';

export function connectIncidentSocket(sessionToken: string) {
  return io(API_BASE_URL, {
    auth: { sessionToken },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 10_000,
    randomizationFactor: 0.5,
  });
}
