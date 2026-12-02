// @vitest-environment jsdom

import { EventEmitter } from 'node:events';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { IncidentEvent, IncidentState } from '@lir/shared';
import { buildState } from '@lir/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OutboxStore,
  RECONNECT_MAX_DELAY_MS,
  RealtimeClient,
  computeReconnectDelayMs,
  createRealtimeStore,
  type OutboxStorage,
  type RealtimeSocketLike,
} from './index';

const incidentId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const clientId1 = '33333333-3333-4333-8333-333333333331';

function createMemoryOutboxStorage(): OutboxStorage {
  const map = new Map<string, unknown>();
  return {
    get: async <T,>(key: string) => map.get(key) as T | undefined,
    set: async (key: string, value: unknown) => {
      map.set(key, value);
    },
    del: async (key: string) => {
      map.delete(key);
    },
  };
}

class FakeSocket implements RealtimeSocketLike {
  connected = false;
  readonly emitter = new EventEmitter();
  readonly managerEmitter = new EventEmitter();
  readonly emitted: Array<{ event: string; args: unknown[] }> = [];
  readonly io = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      this.managerEmitter.on(event, listener);
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      this.managerEmitter.off(event, listener);
    },
  };

  on(event: string, listener: (...args: unknown[]) => void) {
    this.emitter.on(event, listener);
  }

  off(event: string, listener: (...args: unknown[]) => void) {
    this.emitter.off(event, listener);
  }

  emit(event: string, ...args: unknown[]) {
    this.emitted.push({ event, args });
  }

  connect() {
    this.connected = true;
    this.emitter.emit('connect');
  }

  disconnect() {
    this.connected = false;
    this.emitter.emit('disconnect');
  }

  serverEmit(event: string, ...args: unknown[]) {
    this.emitter.emit(event, ...args);
  }

  simulateDrop() {
    this.connected = false;
    this.emitter.emit('disconnect');
    this.managerEmitter.emit('reconnect_attempt', 1);
  }
}

function makeEvent(seq: number, type: IncidentEvent['type'], payload: unknown): IncidentEvent {
  return {
    seq,
    incidentId,
    type,
    actor: { kind: 'participant', id: ownerId },
    occurredAt: seq * 1_000,
    recordedAt: seq * 1_000 + 10,
    prevHash: seq === 1 ? '' : `hash-${seq - 1}`,
    hash: `hash-${seq}`,
    payload,
  } as IncidentEvent;
}

describe('RealtimeClient', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('computes exponential backoff with jitter capped at 10s', () => {
    expect(computeReconnectDelayMs(0, 0)).toBe(250);
    expect(computeReconnectDelayMs(0, 1)).toBe(500);
    expect(computeReconnectDelayMs(2, 1)).toBe(2_000);
    expect(computeReconnectDelayMs(10, 1)).toBe(RECONNECT_MAX_DELAY_MS);
    expect(computeReconnectDelayMs(10, 0)).toBe(5_000);
  });

  it('tracks connectionState, lastEventAt, hello/snapshot, and GapError range recovery', async () => {
    const fakeSocket = new FakeSocket();
    let capturedOptions: Record<string, unknown> | undefined;
    const store = createRealtimeStore();
    const client = new RealtimeClient({
      incidentId,
      sessionToken: 'tok',
      store,
      outbox: new OutboxStore(createMemoryOutboxStorage()),
      socketFactory: (_url, opts) => {
        capturedOptions = opts as Record<string, unknown>;
        return fakeSocket;
      },
    });

    await client.connect();
    expect(capturedOptions?.transports).toEqual(['websocket', 'polling']);
    expect(capturedOptions?.reconnection).toBe(true);
    expect(capturedOptions?.reconnectionDelayMax).toBe(10_000);
    expect(client.connectionState).toBe('connected');
    expect(fakeSocket.emitted[0]).toEqual({ event: 'hello', args: [{}] });

    const e1 = makeEvent(1, 'incident.created', {
      id: incidentId,
      title: 'Warehouse fire',
      type: 'fire',
      status: 'active',
      createdAt: 1_000,
      ownerParticipantId: ownerId,
      location: { lat: 12.97, lng: 77.59 },
    });
    const e2 = makeEvent(2, 'incident.updated', { title: 'Updated fire' });
    const e3 = makeEvent(3, 'incident.updated', { title: 'Step 3' });
    const e4 = makeEvent(4, 'incident.updated', { title: 'Step 4' });
    const e5 = makeEvent(5, 'incident.updated', { title: 'Step 5' });

    const initialSnap: IncidentState = buildState([e1, e2]);
    fakeSocket.serverEmit('snapshot', { state: initialSnap, lastSeq: 2 });
    expect(client.state.lastSeq).toBe(2);
    expect(client.state.incident?.title).toBe('Updated fire');
    expect(client.lastEventAt).not.toBeNull();

    // Gap: receive seq 5 when lastSeq is 2 -> requests missing range fromSeq 3
    fakeSocket.serverEmit('incident-event', e5);
    expect(fakeSocket.emitted.some((e) => e.event === 'events.fetch')).toBe(true);
    const fetchCall = fakeSocket.emitted.find((e) => e.event === 'events.fetch');
    expect(fetchCall?.args[0]).toEqual({ fromSeq: 3 });

    // Missing range arrives in batch -> converges to seq 5
    fakeSocket.serverEmit('events.batch', { events: [e3, e4, e5], hasMore: false });
    expect(client.state.lastSeq).toBe(5);
    expect(client.state.incident?.title).toBe('Step 5');

    // Disconnect -> reconnecting -> offline -> online -> connected (with lastSeq: 5)
    fakeSocket.simulateDrop();
    expect(client.connectionState).toBe('reconnecting');
    window.dispatchEvent(new Event('offline'));
    expect(client.connectionState).toBe('offline');
    window.dispatchEvent(new Event('online'));
    expect(client.connectionState).toBe('connected');
    const helloCalls = fakeSocket.emitted.filter((e) => e.event === 'hello');
    expect(helloCalls[helloCalls.length - 1]).toEqual({
      event: 'hello',
      args: [{ lastSeq: 5 }],
    });

    client.disconnect();
    expect(client.connectionState).toBe('offline');
  });

  it('persists offline commands in outbox, shows "Sending…" then "Sent", and flushes on reconnect', async () => {
    const storage = createMemoryOutboxStorage();
    const outbox = new OutboxStore(storage);
    const store = createRealtimeStore();
    const fakeSocket = new FakeSocket();

    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });

    const client = new RealtimeClient({
      incidentId,
      sessionToken: 'tok',
      store,
      outbox,
      socketFactory: () => fakeSocket,
      now: () => 50_000,
      createId: () => clientId1,
    });

    await client.connect();
    expect(client.connectionState).toBe('offline');

    const sentClientId = await client.sendCommand('message.send', {
      audience: { type: 'all' },
      priority: 'normal',
      requiresAck: false,
      body: 'Offline status check',
      attachments: [],
    });
    expect(sentClientId).toBe(clientId1);
    expect(await outbox.load(incidentId)).toHaveLength(1);
    expect(store.getState().commandStatuses[clientId1]?.status).toBe('sending');
    expect(fakeSocket.emitted).toHaveLength(0);

    function OutboxStatusView() {
      const cmd = store.getState().commandStatuses[clientId1];
      return <span>{cmd?.status === 'sending' ? 'Sending…' : 'Sent'}</span>;
    }

    const { rerender } = render(<OutboxStatusView />);
    expect(screen.getByText('Sending…')).toBeInTheDocument();

    // Come back online and complete hello snapshot sync -> flushes outbox
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    window.dispatchEvent(new Event('online'));
    fakeSocket.serverEmit('snapshot', {
      state: buildState([
        makeEvent(1, 'incident.created', {
          id: incidentId,
          title: 'Fire',
          type: 'fire',
          status: 'active',
          createdAt: 1_000,
          ownerParticipantId: ownerId,
          location: { lat: 12.97, lng: 77.59 },
        }),
      ]),
      lastSeq: 1,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    const commandEmit = fakeSocket.emitted.find((entry) => entry.event === 'command');
    expect(commandEmit).toBeDefined();
    expect(commandEmit?.args[0]).toMatchObject({
      clientId: clientId1,
      type: 'message.send',
    });

    // Simulate server ack callback
    const ackCallback = commandEmit?.args[1] as ((reply: unknown) => void) | undefined;
    await act(async () => {
      ackCallback?.({ ok: true, clientId: clientId1, seq: 2 });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(await outbox.load(incidentId)).toEqual([]);
    expect(store.getState().commandStatuses[clientId1]).toMatchObject({
      status: 'sent',
      seq: 2,
    });
    rerender(<OutboxStatusView />);
    expect(screen.getByText('Sent')).toBeInTheDocument();
  });

  it('runs 5 clock sync pings on connect, sends rich heartbeats, and updates presence/quality', async () => {
    vi.useFakeTimers();
    try {
      const store = createRealtimeStore();
      let localNow = 2_000_000;
      const serverClockOffset = 15_000;

      Object.defineProperty(navigator, 'connection', {
        configurable: true,
        value: { effectiveType: '4g', downlink: 12 },
      });

      const fakeSocket = new FakeSocket();
      const origEmit = fakeSocket.emit.bind(fakeSocket);
      fakeSocket.emit = (event: string, ...args: unknown[]) => {
        origEmit(event, ...args);
        if (event === 'ping') {
          const payload = args[0] as { t0: number };
          const ack = args[1] as ((reply: { t0: number; serverTime: number }) => void) | undefined;
          localNow += 20; // 20ms RTT
          ack?.({ t0: payload.t0, serverTime: localNow + serverClockOffset - 10 });
        }
      };

      const client = new RealtimeClient({
        incidentId,
        sessionToken: 'tok',
        store,
        outbox: new OutboxStore(createMemoryOutboxStorage()),
        socketFactory: () => fakeSocket,
        now: () => localNow,
        syncGlobalClock: false,
      });

      await client.connect();
      await vi.advanceTimersByTimeAsync(0);

      const pingCountOnConnect = fakeSocket.emitted.filter((e) => e.event === 'ping').length;
      expect(pingCountOnConnect).toBe(5);
      expect(client.clockOffsetMs).toBe(serverClockOffset);
      expect(client.rttMs).toBe(20);
      expect(client.quality).toBe('good');

      // Advance 5s -> heartbeat sent with networkType & visibility
      await vi.advanceTimersByTimeAsync(5_000);
      const heartbeats = fakeSocket.emitted.filter((e) => e.event === 'heartbeat');
      expect(heartbeats).toHaveLength(1);
      expect(heartbeats[0]?.args[0]).toMatchObject({
        networkType: '4g',
        visibility: 'visible',
        downlinkMbps: 12,
        quality: 'good',
      });

      // Advance to 30s -> periodic clock ping fires
      await vi.advanceTimersByTimeAsync(25_000);
      expect(fakeSocket.emitted.filter((e) => e.event === 'ping').length).toBe(6);

      // Receive presence.delta -> updates store presenceMeta & participant
      fakeSocket.serverEmit('snapshot', {
        state: buildState([
          makeEvent(1, 'participant.joined', {
            id: ownerId,
            incidentId,
            displayName: 'Owner',
            organization: 'Fire',
            role: 'owner',
            joinedAt: 1_000,
            deviceKind: 'phone',
            lastSeenAt: 1_000,
          }),
        ]),
        lastSeq: 1,
      });
      fakeSocket.serverEmit('presence.delta', {
        incidentId,
        deltas: [
          {
            participantId: ownerId,
            presence: 'connected',
            lastSeenAt: 99_000,
            battery: 76,
            charging: false,
            networkType: '4g',
            visibility: 'visible',
          },
        ],
      });
      expect(client.state.participants[ownerId]?.lastSeenAt).toBe(99_000);
      expect(client.state.participants[ownerId]?.battery).toBe(76);
      expect(store.getState().presenceMeta[ownerId]?.networkType).toBe('4g');

      // Server P0 ack callback + thinned seq advancement
      const p0Ack = vi.fn();
      fakeSocket.serverEmit(
        'incident-event',
        makeEvent(2, 'incident.updated', { title: 'Updated' }),
        p0Ack,
      );
      expect(p0Ack).toHaveBeenCalledWith({ ok: true });

      const fetchesBefore = fakeSocket.emitted.filter((e) => e.event === 'events.fetch').length;
      fakeSocket.serverEmit('incident-event.thinned', { seqs: [3] });
      fakeSocket.serverEmit(
        'incident-event',
        makeEvent(4, 'position.sampled', {
          participantId: ownerId,
          lat: 37.45,
          lng: -121.95,
          capturedAt: 4_000,
          receivedAt: 4_010,
        }),
      );
      expect(fakeSocket.emitted.filter((e) => e.event === 'events.fetch').length).toBe(
        fetchesBefore,
      );
      expect(client.state.lastSeq).toBe(4);
      expect(client.state.participants[ownerId]?.position?.lat).toBe(37.45);

      client.disconnect();
    } finally {
      delete (navigator as { connection?: unknown }).connection;
      vi.useRealTimers();
    }
  });
});
