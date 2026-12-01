import {
  GapError,
  createInitialState,
  reduce,
  type IncidentEvent,
  type IncidentState,
  type SocketCommandType,
} from '@lir/shared';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { OutboxCommand } from './outbox';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';
export type CommandDeliveryStatus = 'sending' | 'sent';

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

export interface RealtimeStoreState {
  incidentId: string | null;
  incidentState: IncidentState;
  connectionState: ConnectionState;
  lastEventAt: number | null;
  outbox: OutboxCommand[];
  commandStatuses: Record<string, TrackedCommand>;
  reset: (incidentId?: string | null) => void;
  setConnectionState: (connectionState: ConnectionState) => void;
  applySnapshot: (state: IncidentState, lastSeq: number) => void;
  applyEvent: (event: IncidentEvent) => { gap: GapRange | null };
  applyEventsBatch: (events: IncidentEvent[]) => { gap: GapRange | null };
  setOutbox: (commands: OutboxCommand[]) => void;
  markCommandSending: (command: OutboxCommand) => void;
  markCommandSent: (clientId: string, seq: number) => void;
}

export function createRealtimeStore() {
  return createStore<RealtimeStoreState>((set, get) => ({
    incidentId: null,
    incidentState: createInitialState(),
    connectionState: 'offline',
    lastEventAt: null,
    outbox: [],
    commandStatuses: {},

    reset: (incidentId = null) =>
      set({
        incidentId,
        incidentState: createInitialState(),
        connectionState: incidentId ? 'connecting' : 'offline',
        lastEventAt: null,
        outbox: [],
        commandStatuses: {},
      }),

    setConnectionState: (connectionState) => set({ connectionState }),

    applySnapshot: (snapshotState, lastSeq) => {
      const normalized =
        snapshotState.lastSeq === lastSeq ? snapshotState : { ...snapshotState, lastSeq };
      set({
        incidentState: normalized,
        lastEventAt: Date.now(),
      });
    },

    applyEvent: (event) => {
      const current = get().incidentState;
      try {
        const next = reduce(current, event);
        if (next !== current) {
          set({
            incidentState: next,
            lastEventAt: Date.now(),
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

    applyEventsBatch: (events) => {
      let current = get().incidentState;
      let changed = false;
      for (const event of events) {
        try {
          const next = reduce(current, event);
          if (next !== current) {
            current = next;
            changed = true;
          }
        } catch (error) {
          if (error instanceof GapError) {
            if (changed) {
              set({ incidentState: current, lastEventAt: Date.now() });
            }
            return {
              gap: { expectedSeq: error.expectedSeq, actualSeq: error.actualSeq },
            };
          }
          throw error;
        }
      }
      if (changed) {
        set({ incidentState: current, lastEventAt: Date.now() });
      }
      return { gap: null };
    },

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
