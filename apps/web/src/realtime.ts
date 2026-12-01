import { io } from 'socket.io-client';
import { API_BASE_URL } from './api';

export function connectIncidentSocket(sessionToken: string) {
  return io(API_BASE_URL, {
    auth: { sessionToken },
    transports: ['websocket'],
    reconnection: true,
  });
}
