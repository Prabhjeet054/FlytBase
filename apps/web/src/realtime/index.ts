import { io } from 'socket.io-client';
import { API_BASE_URL } from '../api';

export {
  RECONNECT_INITIAL_DELAY_MS,
  RECONNECT_JITTER_FACTOR,
  RECONNECT_MAX_DELAY_MS,
  RealtimeClient,
  computeReconnectDelayMs,
} from './RealtimeClient';
export type { RealtimeClientOptions, RealtimeSocketLike, SocketFactory } from './RealtimeClient';
export { OutboxStore } from './outbox';
export type { OutboxCommand, OutboxStorage } from './outbox';
export { createRealtimeStore, realtimeStore, useRealtimeStore } from './store';
export type {
  CommandDeliveryStatus,
  ConnectionState,
  GapRange,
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
