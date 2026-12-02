import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor, MediaRef } from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import type { EventStore } from '../events/eventStore.js';

/** One still every 5 s. Full-rate video is not stored. */
export const KEYFRAME_INTERVAL_MS = 5_000;
/** Frames inside this window of a detection or snapshot request are kept. */
export const BURST_WINDOW_MS = 10_000;

export interface ArchiveFrame {
  incidentId: string;
  droneId: string;
  streamId: string;
  frameNo: number;
  jpeg: Uint8Array;
  width: number;
  height: number;
  capturedAt: number;
  receivedAt: number;
  lat?: number;
  lng?: number;
  headingDeg?: number;
  actor: Actor;
}

interface BufferedFrame extends ArchiveFrame {
  saved: boolean;
}

/**
 * Review storage keeps JPEG stills, not a video file.
 * A keyframe is written every 5 s per stream. Every frame inside ±10 s of a
 * detection or a snapshot request is written as well. Anything else is dropped.
 */
export class FrameArchive {
  private readonly buffers = new Map<string, BufferedFrame[]>();
  private readonly lastKeyframeAt = new Map<string, number>();
  private readonly recordUntil = new Map<string, number>();
  private readonly droneRecordUntil = new Map<string, number>();

  constructor(
    private readonly uploadDir: string,
    private readonly prisma: PrismaClient,
    private readonly eventStore: EventStore,
  ) {}

  async noteInterest(
    incidentId: string,
    droneId: string,
    streamId: string,
    at: number,
  ): Promise<void> {
    const key = streamKey(incidentId, droneId, streamId);
    const until = this.recordUntil.get(key) ?? 0;
    this.recordUntil.set(key, Math.max(until, at + BURST_WINDOW_MS));
    const buffered = this.buffers.get(key) ?? [];
    await Promise.all(
      buffered
        .filter((frame) => !frame.saved && frame.receivedAt >= at - BURST_WINDOW_MS)
        .map((frame) => this.persist(frame)),
    );
  }

  async noteInterestForDrone(incidentId: string, droneId: string, at: number): Promise<void> {
    const droneKey = `${incidentId}:${droneId}`;
    const until = this.droneRecordUntil.get(droneKey) ?? 0;
    this.droneRecordUntil.set(droneKey, Math.max(until, at + BURST_WINDOW_MS));
    for (const key of this.buffers.keys()) {
      if (!key.startsWith(`${droneKey}:`)) continue;
      const streamId = key.slice(`${droneKey}:`.length);
      await this.noteInterest(incidentId, droneId, streamId, at);
    }
  }

  async accept(frame: ArchiveFrame): Promise<void> {
    const key = streamKey(frame.incidentId, frame.droneId, frame.streamId);
    const buffered = this.buffers.get(key) ?? [];
    const stored: BufferedFrame = { ...frame, saved: false };
    buffered.push(stored);
    const oldest = frame.receivedAt - BURST_WINDOW_MS;
    const kept = buffered.filter((item) => item.receivedAt >= oldest);
    this.buffers.set(key, kept);

    const until = Math.max(
      this.recordUntil.get(key) ?? 0,
      this.droneRecordUntil.get(`${frame.incidentId}:${frame.droneId}`) ?? 0,
    );
    const lastKey = this.lastKeyframeAt.get(key);
    const keyframeDue = lastKey === undefined || frame.receivedAt - lastKey >= KEYFRAME_INTERVAL_MS;
    if (frame.receivedAt <= until || keyframeDue) {
      if (keyframeDue) this.lastKeyframeAt.set(key, frame.receivedAt);
      await this.persist(stored);
    }
  }

  private async persist(frame: BufferedFrame): Promise<void> {
    if (frame.saved) return;
    frame.saved = true;
    try {
      await this.writeSnapshot(frame);
    } catch {
      frame.saved = false;
    }
  }

  private async writeSnapshot(frame: BufferedFrame): Promise<void> {
    const relative = join(
      'incidents',
      frame.incidentId,
      'frames',
      `${frame.droneId}-${frame.streamId}-${frame.frameNo}-${frame.capturedAt}.jpg`,
    );
    const absolute = join(this.uploadDir, relative);
    await mkdir(join(this.uploadDir, 'incidents', frame.incidentId, 'frames'), { recursive: true });
    await writeFile(absolute, frame.jpeg);
    const id = randomUUID();
    const media: MediaRef = {
      id,
      kind: 'snapshot',
      mime: 'image/jpeg',
      bytes: frame.jpeg.byteLength,
      width: frame.width,
      height: frame.height,
      thumbUrl: relative,
      url: relative,
      ...(frame.lat !== undefined ? { lat: frame.lat } : {}),
      ...(frame.lng !== undefined ? { lng: frame.lng } : {}),
      ...(frame.headingDeg !== undefined ? { headingDeg: frame.headingDeg } : {}),
      capturedAt: frame.capturedAt,
    };
    await this.prisma.media.create({
      data: {
        id,
        incidentId: frame.incidentId,
        kind: 'snapshot',
        mime: media.mime,
        bytes: media.bytes,
        width: media.width,
        height: media.height,
        thumbUrl: relative,
        url: relative,
        lat: frame.lat ?? null,
        lng: frame.lng ?? null,
        headingDeg: frame.headingDeg ?? null,
        capturedAt: BigInt(frame.capturedAt),
      },
    });
    await this.eventStore.append(frame.incidentId, 'media.shared', frame.actor, frame.receivedAt, {
      incidentId: frame.incidentId,
      sharedBy: frame.droneId,
      media,
    });
  }
}

function streamKey(incidentId: string, droneId: string, streamId: string): string {
  return `${incidentId}:${droneId}:${streamId}`;
}
