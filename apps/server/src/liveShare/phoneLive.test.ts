import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeCsiVideoFrame, type IncidentEvent } from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrameArchive } from '../csi/frameArchive.js';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import { LIVE_SHARE_MAX_MS, PhoneLiveShares } from './phoneLive.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const participantId = '22222222-2222-4222-8222-222222222222';
const shareId = '33333333-3333-4333-8333-333333333333';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

let dir: string;
let clock: number;

beforeEach(async () => {
  vi.useFakeTimers();
  clock = 1_700_000_000_000;
  vi.setSystemTime(clock);
  dir = await mkdtemp(join(tmpdir(), 'lir-live-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function harness() {
  const events: IncidentEvent[] = [];
  const emitter = new EventEmitter();
  let seq = 0;
  const eventStore = {
    emitter,
    append: vi.fn(async (incident: string, type: string, actor: unknown, occurredAt: number, payload: unknown) => {
      seq += 1;
      const event = { seq, incidentId: incident, type, actor, occurredAt, recordedAt: Date.now(), payload } as IncidentEvent;
      events.push(event);
      emitter.emit('appended', event);
      return event;
    }),
  } as unknown as EventStore;
  const prisma = { media: { create: vi.fn(async () => ({})) } } as unknown as PrismaClient;
  const frames: unknown[] = [];
  const live = new PhoneLiveShares({
    eventStore,
    projections: {
      getOrLoad: vi.fn(async () => ({ participants: { [participantId]: { position: { lat: 37.4, lng: -121.9 } } } })),
    } as unknown as IncidentProjectionManager,
    enqueueFrame: (_incident, frame) => frames.push(frame),
    archive: new FrameArchive(dir, prisma, eventStore),
  });
  return { live, events, frames, eventStore };
}

function frame(frameNo: number, source = participantId, streamId = 'phone') {
  return encodeCsiVideoFrame(
    { droneId: source, streamId, frameNo, capturedAt: Date.now(), width: 640, height: 480, mime: 'image/jpeg' },
    JPEG,
  );
}

describe('PhoneLiveShares', () => {
  it('relays frames, keeps keyframes every 5 s, and stops itself after 10 minutes', async () => {
    const { live, events, frames, eventStore } = harness();
    expect(await live.handleFrame(incidentId, participantId, frame(0))).toEqual({ ok: false, code: 'not_sharing' });
    await eventStore.append(incidentId, 'live_share.started', { kind: 'participant', id: participantId }, Date.now(), {
      shareId,
      participantId,
      source: 'phone',
    });

    for (let index = 0; index < 12; index += 1) {
      expect(await live.handleFrame(incidentId, participantId, frame(index))).toEqual({ ok: true });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(frames).toHaveLength(12);
    const stored = await readdir(join(dir, 'incidents', incidentId, 'frames'));
    expect(stored.length).toBeGreaterThanOrEqual(2);
    expect(stored.every((name) => name.startsWith(`${participantId}-phone-`))).toBe(true);

    // Another person's id in the header is refused.
    expect(await live.handleFrame(incidentId, participantId, frame(99, shareId))).toEqual({ ok: false, code: 'forbidden' });

    await vi.advanceTimersByTimeAsync(LIVE_SHARE_MAX_MS);
    const stopped = events.filter((event) => event.type === 'live_share.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.payload).toMatchObject({ shareId, reason: 'time_limit' });
    expect(await live.handleFrame(incidentId, participantId, frame(100))).toEqual({ ok: false, code: 'not_sharing' });
    live.close();
  });

  it('stops when the sharer disconnects', async () => {
    const { live, events, eventStore } = harness();
    await eventStore.append(incidentId, 'live_share.started', { kind: 'participant', id: participantId }, Date.now(), {
      shareId,
      participantId,
    });
    await live.stopForParticipant(incidentId, participantId, 'disconnected');
    expect(events.at(-1)).toMatchObject({ type: 'live_share.stopped', payload: { reason: 'disconnected' } });
    await vi.advanceTimersByTimeAsync(LIVE_SHARE_MAX_MS);
    expect(events.filter((event) => event.type === 'live_share.stopped')).toHaveLength(1);
    live.close();
  });
});
