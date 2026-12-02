import { Priority, type IncidentEvent } from '@lir/shared';
import { describe, expect, it } from 'vitest';
import {
  PrioritySendScheduler,
  VIDEO_PAUSED_MESSAGE,
  computeTickBudgetBytes,
  type SchedulableSocketLike,
} from './scheduler.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const pA = '22222222-2222-4222-8222-222222222221';
const pB = '22222222-2222-4222-8222-222222222222';
const drone1 = '33333333-3333-4333-8333-333333333331';

interface EmittedCall {
  viaVolatile: boolean;
  event: string;
  payload: unknown;
  ack?: () => void;
}

class MockSocket implements SchedulableSocketLike {
  connected = true;
  data: { incidentId?: string; participantId?: string; role?: string };
  conn: { writeBuffer: unknown[] };
  readonly calls: EmittedCall[] = [];
  readonly volatile = {
    emit: (event: string, payload?: unknown) => {
      this.calls.push({ viaVolatile: true, event, payload });
    },
  };

  constructor(
    readonly id: string,
    participantId: string,
    role: string = 'field',
  ) {
    this.data = { incidentId, participantId, role };
    this.conn = { writeBuffer: [] };
  }

  emit(event: string, payload?: unknown, ack?: () => void) {
    this.calls.push({ viaVolatile: false, event, payload, ack });
  }
}

function makePositionEvent(seq: number, participantId: string, lat: number): IncidentEvent {
  return {
    seq,
    incidentId,
    type: 'position.sampled',
    actor: { kind: 'participant', id: participantId },
    occurredAt: seq * 1_000,
    recordedAt: seq * 1_000 + 5,
    prevHash: seq === 1 ? '' : `h-${seq - 1}`,
    hash: `h-${seq}`,
    payload: {
      participantId,
      lat,
      lng: -121.9,
      capturedAt: seq * 1_000,
      receivedAt: seq * 1_000 + 5,
    },
  };
}

function makeTelemetryEvent(seq: number, droneId: string, battery: number): IncidentEvent {
  return {
    seq,
    incidentId,
    type: 'drone.telemetry.sampled',
    actor: { kind: 'drone', id: droneId },
    occurredAt: seq * 1_000,
    recordedAt: seq * 1_000 + 5,
    prevHash: `h-${seq - 1}`,
    hash: `h-${seq}`,
    payload: {
      droneId,
      capturedAt: seq * 1_000,
      receivedAt: seq * 1_000 + 5,
      fields: { battery: { value: battery, unit: '%' } },
    },
  };
}

function makeMessageEvent(seq: number, urgent: boolean, body: string): IncidentEvent {
  return {
    seq,
    incidentId,
    type: 'message.sent',
    actor: { kind: 'participant', id: pA },
    occurredAt: seq * 1_000,
    recordedAt: seq * 1_000 + 5,
    prevHash: `h-${seq - 1}`,
    hash: `h-${seq}`,
    payload: {
      id: `44444444-4444-4444-8444-4444444444${String(seq).padStart(2, '0')}`,
      incidentId,
      from: pA,
      audience: { type: 'all' },
      priority: urgent ? 'urgent' : 'normal',
      requiresAck: urgent,
      body,
      attachments: [],
      createdAt: seq * 1_000,
    },
  };
}

describe('PrioritySendScheduler', () => {
  it('drains highest priorities first within throughput and writeBuffer byte budget', () => {
    let now = 10_000;
    const scheduler = new PrioritySendScheduler({ autoStart: false, now: () => now });
    const socket = new MockSocket('s-1', pA);
    scheduler.registerSocket(socket);

    // 0.08 Mbps -> 80,000 bits/s = 10,000 B/s -> 500 bytes per 50ms tick
    scheduler.updateClientMetrics(socket.id, { downlinkMbps: 0.08, rttMs: 120, quality: 'bad' });
    expect(
      computeTickBudgetBytes(
        { downlinkMbps: 0.08, rttMs: 120, reportedQuality: 'bad', updatedAt: now },
        0,
      ),
    ).toBe(500);

    // Lower priority events queued BEFORE higher priority event
    scheduler.enqueueCustomItem(socket.id, {
      priority: Priority.P4,
      eventName: 'custom.p4',
      payload: { pad: 'x'.repeat(250) },
    });
    scheduler.enqueueCustomItem(socket.id, {
      priority: Priority.P2,
      eventName: 'custom.p2',
      payload: { pad: 'y'.repeat(250) },
    });
    scheduler.enqueueCustomItem(socket.id, {
      priority: Priority.P1,
      eventName: 'custom.p1',
      payload: { pad: 'z'.repeat(250) },
    });

    const beforeStats = scheduler.getSocketStats(socket.id)!;
    expect(beforeStats.queuedCountsByPriority[Priority.P1]).toBe(1);
    expect(beforeStats.queuedCountsByPriority[Priority.P2]).toBe(1);
    expect(beforeStats.queuedCountsByPriority[Priority.P4]).toBe(1);

    // Tick 1 (budget 500B): P1 (~265B) fits, P2 would exceed 500B total so waits!
    scheduler.tick();
    expect(socket.calls.map((c) => c.event)).toEqual(['custom.p1']);
    expect(scheduler.getSocketStats(socket.id)?.queuedCountsByPriority[Priority.P2]).toBe(1);
    expect(scheduler.getSocketStats(socket.id)?.queuedCountsByPriority[Priority.P4]).toBe(1);

    // writeBuffer scaling shrinks budget when socket is backed up
    socket.conn.writeBuffer = new Array(16).fill({});
    const halfBudgetStats = scheduler.getSocketStats(socket.id)!;
    expect(halfBudgetStats.tickBudgetBytes).toBe(250); // 500 * 0.5

    // Tick 2 with writeBuffer=64 -> non-P0 budget 0 -> P2 waits
    socket.conn.writeBuffer = new Array(64).fill({});
    scheduler.tick();
    expect(socket.calls.map((c) => c.event)).toEqual(['custom.p1']);

    // Clear writeBuffer and give good throughput -> remaining P2 then P4 drain in order
    socket.conn.writeBuffer = [];
    scheduler.updateClientMetrics(socket.id, { downlinkMbps: 10, rttMs: 30, quality: 'good' });
    now += 50;
    scheduler.tick();
    expect(socket.calls.map((c) => c.event)).toEqual(['custom.p1', 'custom.p2', 'custom.p4']);
  });

  it('coalesces P2 positions and P3 telemetry to latest per subject and records thinned seqs', () => {
    const scheduler = new PrioritySendScheduler({ autoStart: false, now: () => 1_000 });
    const socket = new MockSocket('s-coalesce', pA);
    scheduler.registerSocket(socket);

    scheduler.enqueueIncidentEvent(makePositionEvent(1, pA, 37.1));
    scheduler.enqueueIncidentEvent(makePositionEvent(2, pA, 37.2));
    scheduler.enqueueIncidentEvent(makePositionEvent(3, pA, 37.3));
    scheduler.enqueueIncidentEvent(makePositionEvent(4, pB, 37.9));
    scheduler.enqueueIncidentEvent(makeTelemetryEvent(5, drone1, 90));
    scheduler.enqueueIncidentEvent(makeTelemetryEvent(6, drone1, 88));

    const stats = scheduler.getSocketStats(socket.id)!;
    expect(stats.queuedCountsByPriority[Priority.P2]).toBe(2); // 1 for pA, 1 for pB
    expect(stats.queuedCountsByPriority[Priority.P3]).toBe(1); // 1 for drone1
    expect(stats.coalescedItems).toBe(3);

    scheduler.tick();

    const events = socket.calls
      .filter((call) => call.event === 'incident-event')
      .map((call) => call.payload as IncidentEvent);
    expect(events.map((e) => e.seq)).toEqual([3, 4, 6]);

    const thinnedCall = socket.calls.find((call) => call.event === 'incident-event.thinned');
    expect(thinnedCall?.payload).toEqual({ seqs: [1, 2, 5] });
  });

  it('never drops or coalesces P0 items and retries until client acks', () => {
    let now = 5_000;
    const scheduler = new PrioritySendScheduler({
      autoStart: false,
      p0RetryIntervalMs: 500,
      now: () => now,
    });
    const socket = new MockSocket('s-p0', pA);
    scheduler.registerSocket(socket);
    // Even if writeBuffer is full (non-P0 paused), P0 still transmits!
    socket.conn.writeBuffer = new Array(100).fill({});

    const u1 = makeMessageEvent(1, true, 'URGENT 1');
    const u2 = makeMessageEvent(2, true, 'URGENT 2');
    scheduler.enqueueIncidentEvent(u1);
    scheduler.enqueueIncidentEvent(u2);

    scheduler.tick();
    expect(socket.calls).toHaveLength(2);
    expect(scheduler.getSocketStats(socket.id)?.pendingP0Acks).toBe(2);

    // Before retry interval (200ms later): no resend yet
    now += 200;
    scheduler.tick();
    expect(socket.calls).toHaveLength(2);

    // Client acks u1; u2 remains unacked -> after 500ms only u2 is re-sent
    socket.calls[0]!.ack?.();
    expect(scheduler.getSocketStats(socket.id)?.pendingP0Acks).toBe(1);

    now += 400; // total 600ms since first send
    scheduler.tick();
    expect(socket.calls).toHaveLength(3);
    expect((socket.calls[2]!.payload as IncidentEvent).seq).toBe(2);

    // Client acks u2 -> no further retries
    socket.calls[2]!.ack?.();
    expect(scheduler.getSocketStats(socket.id)?.pendingP0Acks).toBe(0);

    now += 1_000;
    scheduler.tick();
    expect(socket.calls).toHaveLength(3);
  });

  it('sends P5 video via socket.volatile and adapts cadence per quality including paused + still', () => {
    let now = 10_000;
    const scheduler = new PrioritySendScheduler({ autoStart: false, now: () => now });
    const socket = new MockSocket('s-video', pA);
    scheduler.registerSocket(socket);

    // 1. GOOD -> 5 fps (200ms interval)
    scheduler.updateClientMetrics(socket.id, { downlinkMbps: 10, rttMs: 25, quality: 'good' });
    scheduler.enqueueVideoFrame(incidentId, { droneId: drone1, capturedAt: now, frameId: 'f1' });
    scheduler.tick();
    expect(socket.calls.at(-1)).toMatchObject({
      viaVolatile: true,
      event: 'drone.video.frame',
    });

    // 100ms later (< 200ms) -> held; another frame 50ms later coalesces and increments droppedFrames
    now += 100;
    scheduler.enqueueVideoFrame(incidentId, { droneId: drone1, capturedAt: now, frameId: 'f2' });
    scheduler.tick();
    expect(socket.calls).toHaveLength(1);
    now += 50;
    scheduler.enqueueVideoFrame(incidentId, { droneId: drone1, capturedAt: now, frameId: 'f3' });
    scheduler.tick();
    expect(socket.calls).toHaveLength(1);
    expect(scheduler.getSocketStats(socket.id)?.droppedFrames).toBe(1);

    // 200ms since f1 -> f3 sends
    now += 50;
    scheduler.tick();
    expect(socket.calls).toHaveLength(2);
    expect((socket.calls[1]!.payload as { frameId: string }).frameId).toBe('f3');

    // 2. POOR -> 1 fps (1000ms interval)
    scheduler.updateClientMetrics(socket.id, { downlinkMbps: 0.5, rttMs: 500, quality: 'poor' });
    now += 500;
    scheduler.enqueueVideoFrame(incidentId, { droneId: drone1, capturedAt: now, frameId: 'f4' });
    scheduler.tick();
    expect(socket.calls).toHaveLength(2); // gated (< 1000ms)
    now += 500;
    scheduler.tick();
    expect(socket.calls).toHaveLength(3);

    // 3. BAD -> thumbnail every 5s
    scheduler.updateClientMetrics(socket.id, { downlinkMbps: 0.1, rttMs: 1_200, quality: 'bad' });
    now += 2_000;
    scheduler.enqueueVideoFrame(incidentId, {
      droneId: drone1,
      capturedAt: now,
      frameId: 'f5',
      thumbnailData: 'thumb-bytes',
    });
    scheduler.tick();
    expect(socket.calls).toHaveLength(3); // < 5000ms
    now += 3_000;
    scheduler.tick();
    expect(socket.calls).toHaveLength(4);
    expect(socket.calls[3]!.payload).toMatchObject({
      frameId: 'f5',
      variant: 'thumbnail',
      data: 'thumb-bytes',
    });

    // 4. VERY BAD -> paused with message, frames dropped, tap-to-still delivers once
    scheduler.updateClientMetrics(socket.id, {
      downlinkMbps: 0.02,
      rttMs: 3_000,
      quality: 'very_bad',
    });
    expect(scheduler.getSocketStats(socket.id)?.videoMode).toBe('paused');

    now += 100;
    scheduler.enqueueVideoFrame(incidentId, {
      droneId: drone1,
      capturedAt: now,
      frameId: 'f6',
      thumbnailData: 'still-bytes',
    });
    scheduler.tick();
    const pausedNotice = socket.calls.find((call) => call.event === 'drone.video.paused');
    expect(pausedNotice?.payload).toEqual({
      droneId: drone1,
      message: VIDEO_PAUSED_MESSAGE,
      canRequestStill: true,
    });

    expect(scheduler.requestVideoStill(socket.id, drone1)).toBe(true);
    scheduler.tick();
    const stillCall = socket.calls[socket.calls.length - 1]!;
    expect(stillCall.viaVolatile).toBe(true);
    expect(stillCall.event).toBe('drone.video.frame');
    expect(stillCall.payload).toMatchObject({ variant: 'still', data: 'still-bytes' });
  });

  it('at 20 KB/s prioritizes 10 urgent messages first, coalesces 200 positions to 5 subjects, and drops 50 video frames before any position', () => {
    let now = 20_000;
    const scheduler = new PrioritySendScheduler({ autoStart: false, now: () => now });
    const socket = new MockSocket('s-20kbps', pA);
    scheduler.registerSocket(socket);

    // 20 KB/s = 20,000 B/s = 160,000 bps = 0.16 Mbps -> 1,000 bytes per 50ms tick
    scheduler.updateClientMetrics(socket.id, { downlinkMbps: 0.16, rttMs: 250, quality: 'poor' });
    expect(scheduler.getSocketStats(socket.id)?.tickBudgetBytes).toBe(1_000);

    const subjects = [
      '22222222-2222-4222-8222-222222222201',
      '22222222-2222-4222-8222-222222222202',
      '22222222-2222-4222-8222-222222222203',
      '22222222-2222-4222-8222-222222222204',
      '22222222-2222-4222-8222-222222222205',
    ];

    let seq = 1;
    // Queue 200 position updates across 5 subjects (40 per subject) BEFORE urgent messages
    for (let round = 0; round < 40; round += 1) {
      for (let s = 0; s < subjects.length; s += 1) {
        scheduler.enqueueIncidentEvent(makePositionEvent(seq, subjects[s]!, 37 + round * 0.001));
        seq += 1;
      }
    }

    // Queue 50 video frames across 5 drone subjects
    for (let i = 0; i < 50; i += 1) {
      scheduler.enqueueVideoFrame(incidentId, {
        droneId: `33333333-3333-4333-8333-33333333330${(i % 5) + 1}`,
        capturedAt: now + i,
        frameId: `frame-${i}`,
        data: 'x'.repeat(240),
      });
    }

    // Queue 10 urgent messages (P0)
    const urgentSeqs: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      urgentSeqs.push(seq);
      scheduler.enqueueIncidentEvent(makeMessageEvent(seq, true, `Urgent ${i + 1}`));
      seq += 1;
    }

    const preTickStats = scheduler.getSocketStats(socket.id)!;
    expect(preTickStats.queuedCountsByPriority[Priority.P0]).toBe(10);
    expect(preTickStats.queuedCountsByPriority[Priority.P2]).toBe(5);
    expect(preTickStats.coalescedItems).toBe(195 + 45);

    // Tick 1: first bytes sent MUST be all 10 urgent P0 messages; all 50 video frames drop before any position sends
    scheduler.tick();
    const firstTenCalls = socket.calls.slice(0, 10);
    expect(firstTenCalls).toHaveLength(10);
    expect(
      firstTenCalls.map((call) => {
        expect(call.event).toBe('incident-event');
        const ev = call.payload as IncidentEvent;
        expect(ev.type).toBe('message.sent');
        return ev.seq;
      }),
    ).toEqual(urgentSeqs);

    // Ack all P0 calls so retries do not clutter subsequent emissions
    for (const call of firstTenCalls) {
      call.ack?.();
    }

    const postTick1Stats = scheduler.getSocketStats(socket.id)!;
    expect(postTick1Stats.droppedFrames).toBe(50);
    expect(postTick1Stats.videoFramesSent).toBe(0);
    expect(
      socket.calls.filter(
        (call) =>
          call.event === 'incident-event' &&
          (call.payload as IncidentEvent).type === 'position.sampled',
      ),
    ).toHaveLength(0);

    // Advance additional 50ms ticks until the 5 coalesced positions drain
    for (let step = 0; step < 10; step += 1) {
      now += 50;
      scheduler.tick();
    }

    const emittedEvents = socket.calls
      .filter((call) => call.event === 'incident-event')
      .map((call) => call.payload as IncidentEvent);
    const emittedPositions = emittedEvents.filter((ev) => ev.type === 'position.sampled');
    expect(emittedPositions).toHaveLength(5);
    expect(emittedPositions.map((ev) => ev.seq)).toEqual([196, 197, 198, 199, 200]);
    expect(socket.calls.filter((call) => call.event === 'drone.video.frame')).toHaveLength(0);
  });

  it('keeps P0 items alive across a simulated budget of 0 for 10s and delivers once budget returns', () => {
    let now = 30_000;
    const scheduler = new PrioritySendScheduler({
      autoStart: false,
      p0RetryIntervalMs: 1_000,
      now: () => now,
    });

    // Subcase A: connected socket with 0 byte budget (writeBuffer >= pause watermark & 0 Mbps)
    // and no client acks during the 10s congestion stall
    const congested = new MockSocket('s-zero-budget', pA);
    scheduler.registerSocket(congested);
    congested.conn.writeBuffer = new Array(80).fill({});
    scheduler.updateClientMetrics(congested.id, {
      downlinkMbps: 0,
      rttMs: 4_000,
      quality: 'very_bad',
    });
    expect(scheduler.getSocketStats(congested.id)?.tickBudgetBytes).toBe(0);

    scheduler.enqueueIncidentEvent(makePositionEvent(1, pB, 37.5), congested.id);
    scheduler.enqueueIncidentEvent(
      makeMessageEvent(2, true, 'SURVIVE 10S ZERO BUDGET 1'),
      congested.id,
    );
    scheduler.enqueueIncidentEvent(
      makeMessageEvent(3, true, 'SURVIVE 10S ZERO BUDGET 2'),
      congested.id,
    );

    // Run 200 ticks of 50ms = 10,000ms (10s) with 0 budget and unacked transport
    for (let tick = 0; tick < 200; tick += 1) {
      scheduler.tick();
      now += 50;
    }

    // Zero P2 items could send while budget was 0; both P0 items still survive unacked
    expect(
      congested.calls.some(
        (call) =>
          call.event === 'incident-event' &&
          (call.payload as IncidentEvent).type === 'position.sampled',
      ),
    ).toBe(false);
    expect(scheduler.getSocketStats(congested.id)?.pendingP0Acks).toBe(2);

    // Budget returns -> next retry tick delivers & client acks all P0 items plus waiting P2
    congested.conn.writeBuffer = [];
    scheduler.updateClientMetrics(congested.id, { downlinkMbps: 5, rttMs: 40, quality: 'good' });
    now += 1_000;
    const callsBeforeRecovery = congested.calls.length;
    scheduler.tick();

    const recoveredP0Calls = congested.calls
      .slice(callsBeforeRecovery)
      .filter(
        (call) =>
          call.event === 'incident-event' &&
          (call.payload as IncidentEvent).type === 'message.sent',
      );
    expect(recoveredP0Calls.map((call) => (call.payload as IncidentEvent).seq)).toEqual([2, 3]);
    for (const call of recoveredP0Calls) {
      call.ack?.();
    }
    expect(scheduler.getSocketStats(congested.id)?.pendingP0Acks).toBe(0);

    // Subcase B: disconnected link (effective 0 budget for 10s = 200 ticks)
    const offlineSocket = new MockSocket('s-zero-offline', pB);
    offlineSocket.connected = false;
    scheduler.registerSocket(offlineSocket);
    scheduler.enqueueIncidentEvent(makeMessageEvent(4, true, 'OFFLINE 10S P0'), offlineSocket.id);

    for (let tick = 0; tick < 200; tick += 1) {
      scheduler.tick();
      now += 50;
    }
    expect(offlineSocket.calls).toHaveLength(0);
    expect(scheduler.getSocketStats(offlineSocket.id)?.queuedCountsByPriority[Priority.P0]).toBe(1);

    offlineSocket.connected = true;
    scheduler.tick();
    expect(offlineSocket.calls).toHaveLength(1);
    expect((offlineSocket.calls[0]!.payload as IncidentEvent).seq).toBe(4);
    offlineSocket.calls[0]!.ack?.();
    expect(scheduler.getSocketStats(offlineSocket.id)?.pendingP0Acks).toBe(0);
  });

  it('sends a stream only to its room and replays the cached frame on subscribe', () => {
    const scheduler = new PrioritySendScheduler({ autoStart: false, now: () => 1_000 });
    const watching = new MockSocket('watching', pA);
    const hidden = new MockSocket('hidden', pB);
    const watchingRooms = new Set([`incident:${incidentId}:drone:${drone1}:thermal`]);
    const hiddenRooms = new Set([`incident:${incidentId}`]);
    (watching as MockSocket & { rooms: Set<string> }).rooms = watchingRooms;
    (hidden as MockSocket & { rooms: Set<string> }).rooms = hiddenRooms;
    scheduler.registerSocket(watching);
    scheduler.registerSocket(hidden);
    scheduler.enqueueVideoFrame(incidentId, {
      droneId: drone1,
      streamId: 'thermal',
      capturedAt: 1_000,
      data: 'data:image/jpeg;base64,aaa',
    });
    scheduler.tick();
    expect(watching.calls.filter((call) => call.event === 'drone.video.frame')).toHaveLength(1);
    expect(watching.calls[0]?.viaVolatile).toBe(true);
    expect(hidden.calls.filter((call) => call.event === 'drone.video.frame')).toHaveLength(0);

    const late = new MockSocket('late', pA);
    const lateRooms = new Set<string>();
    (late as MockSocket & { rooms: Set<string> }).rooms = lateRooms;
    scheduler.registerSocket(late);
    lateRooms.add(`incident:${incidentId}:drone:${drone1}:thermal`);
    expect(scheduler.deliverCachedFrame(late.id, drone1, 'thermal')).toBe(true);
    scheduler.tick();
    expect(late.calls.some((call) => call.event === 'drone.video.frame')).toBe(true);
  });
});
