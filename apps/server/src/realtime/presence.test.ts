import type { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PresenceDeltaBroadcaster, parseHeartbeatPayload } from './presence.js';

describe('heartbeat parsing and throttled presence deltas', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('parses battery, charging, networkType, and visibility fields', () => {
    expect(
      parseHeartbeatPayload({
        battery: 82,
        charging: true,
        networkType: '4g',
        visibility: 'visible',
      }),
    ).toEqual({
      battery: 82,
      charging: true,
      networkType: '4g',
      visibility: 'visible',
    });

    expect(parseHeartbeatPayload({ battery: 0.42, visibility: 'hidden' })).toEqual({
      battery: 42,
      visibility: 'hidden',
    });

    expect(parseHeartbeatPayload({ batteryPercent: 78 })).toEqual({ battery: 78 });
  });

  it('throttles presence.delta broadcasts to at most 1/s per incident and coalesces updates', () => {
    const emissions: Array<{ room: string; event: string; payload: unknown }> = [];
    const io = {
      to: (room: string) => ({
        emit: (event: string, payload: unknown) => {
          emissions.push({ room, event, payload });
        },
      }),
    } as unknown as Server;

    vi.setSystemTime(10_000);
    const broadcaster = new PresenceDeltaBroadcaster(io, 1_000, () => Date.now());

    // First heartbeat -> emitted immediately
    broadcaster.record('inc-1', {
      participantId: 'p1',
      presence: 'connected',
      lastSeenAt: Date.now(),
      battery: 90,
      visibility: 'visible',
    });
    expect(emissions).toHaveLength(1);

    // Rapid heartbeats within 1s -> coalesced and deferred
    vi.advanceTimersByTime(200);
    broadcaster.record('inc-1', {
      participantId: 'p1',
      presence: 'connected',
      lastSeenAt: Date.now(),
      battery: 89,
      visibility: 'visible',
    });
    vi.advanceTimersByTime(100);
    broadcaster.record('inc-1', {
      participantId: 'p1',
      presence: 'connected',
      lastSeenAt: Date.now(),
      battery: 88,
    });
    vi.advanceTimersByTime(100);
    broadcaster.record('inc-1', {
      participantId: 'p2',
      presence: 'connected',
      lastSeenAt: Date.now(),
      networkType: '3g',
    });
    // Different incident emits independently
    broadcaster.record('inc-2', {
      participantId: 'p3',
      presence: 'connected',
      lastSeenAt: Date.now(),
    });

    expect(emissions).toHaveLength(2);
    expect(emissions[1]?.room).toBe('incident:inc-2');

    // Advance remaining 600ms -> single coalesced broadcast for inc-1 at t=10_000+1_000
    vi.advanceTimersByTime(600);
    expect(emissions).toHaveLength(3);
    expect(emissions[2]).toEqual({
      room: 'incident:inc-1',
      event: 'presence.delta',
      payload: {
        incidentId: 'inc-1',
        deltas: [
          {
            participantId: 'p1',
            presence: 'connected',
            lastSeenAt: 10_300,
            battery: 88,
            visibility: 'visible',
          },
          {
            participantId: 'p2',
            presence: 'connected',
            lastSeenAt: 10_400,
            networkType: '3g',
          },
        ],
      },
    });

    broadcaster.close();
  });
});
