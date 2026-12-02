import { mkdtempSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { EventStore } from '../events/eventStore.js';
import type { PrismaClient } from '@prisma/client';
import { detectionAlertMessage, detectionPlace } from './detectionPlace.js';
import { FrameArchive } from './frameArchive.js';
import { nextStreamState } from './streamHealth.js';
import { getSite } from '../sites.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const droneId = '33333333-3333-4333-8333-333333333301';

describe('stream health', () => {
  const base = {
    lastFrameAt: 10_000,
    lastTelemetryAt: 10_000,
    telemetryFreshMs: 5_000,
    stopped: false,
    linkLost: false,
  };

  it('moves from live to delayed to frozen while telemetry continues', () => {
    expect(nextStreamState({ ...base, now: 11_000 })).toBe('live');
    expect(nextStreamState({ ...base, now: 12_000 })).toBe('delayed');
    expect(nextStreamState({ ...base, now: 14_100 })).toBe('frozen');
  });

  it('stays delayed when telemetry has also stopped, and disconnects on link loss', () => {
    const telemetryStoppedAt = 10_000;
    expect(nextStreamState({ ...base, now: 16_000, lastTelemetryAt: telemetryStoppedAt })).toBe(
      'delayed',
    );
    expect(nextStreamState({ ...base, now: 16_000, linkLost: true })).toBe('disconnected');
  });

  it('reports stopped when the simulator said so', () => {
    expect(nextStreamState({ ...base, now: 10_100, stopped: true })).toBe('stopped');
  });
});

describe('detection place', () => {
  it('names the building roof that contains the point', () => {
    const place = detectionPlace(getSite('chemical-site'), 37.39982, -121.90043);
    expect(place?.phrase).toBe('roof of Building B');
    expect(
      detectionAlertMessage({ streamId: 'thermal', label: 'person', place: place?.phrase }),
    ).toBe('Thermal: person detected on roof of Building B');
  });
});

describe('frame archive', () => {
  it('keeps a keyframe every 5 s and every frame inside a detection window', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lir-frames-'));
    const media: Array<{ kind: string; url: string }> = [];
    const events: Array<{ type: string; actor: { kind: string } }> = [];
    const prisma = {
      media: {
        create: vi.fn(async ({ data }: { data: { kind: string; url: string } }) =>
          media.push(data),
        ),
      },
    } as unknown as PrismaClient;
    const eventStore = {
      append: vi.fn(async (_id: string, type: string, actor: { kind: string }) => {
        events.push({ type, actor });
      }),
    } as unknown as EventStore;
    const archive = new FrameArchive(dir, prisma, eventStore);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const send = (frameNo: number, at: number) =>
      archive.accept({
        incidentId,
        droneId,
        streamId: 'thermal',
        frameNo,
        jpeg,
        width: 8,
        height: 8,
        capturedAt: at,
        receivedAt: at,
        actor: { kind: 'simulator', id: 'sim-01' },
      });

    await send(1, 0);
    await send(2, 1_000);
    await send(3, 5_000);
    expect(media).toHaveLength(2);
    await archive.noteInterest(incidentId, droneId, 'thermal', 5_000);
    expect(media.length).toBeGreaterThanOrEqual(3);
    await send(4, 6_000);
    await send(5, 20_000);
    const saved = media.length;
    expect(saved).toBe(5);
    expect(media.every((row) => row.kind === 'snapshot')).toBe(true);
    expect(
      events.every((event) => event.type === 'media.shared' && event.actor.kind === 'simulator'),
    ).toBe(true);
    expect(readFileSync(join(dir, media[0]!.url)).length).toBe(jpeg.byteLength);
  });
});
