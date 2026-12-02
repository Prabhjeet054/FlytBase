import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import { PhotoRejected, PhotoUploads } from './photoUploads.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const participantId = '22222222-2222-4222-8222-222222222222';
const CHUNK = 64 * 1024;

let dir: string;
let jpeg: Buffer;
let thumb: Buffer;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lir-photos-'));
  const noise = Buffer.alloc(900 * 600 * 3);
  for (let index = 0; index < noise.length; index += 1) noise[index] = (index * 7919) % 251;
  jpeg = await sharp(noise, { raw: { width: 900, height: 600, channels: 3 } })
    .jpeg({ quality: 90 })
    .withExif({ IFD0: { Make: 'TestPhone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 23/1 59/1' } })
    .toBuffer();
  thumb = await sharp(jpeg).resize(200).jpeg().toBuffer();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function harness() {
  const appended: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const prisma = {
    media: { create: vi.fn(async () => ({})), update: vi.fn(async () => ({})) },
    participant: { findMany: vi.fn(async () => []) },
  } as unknown as PrismaClient;
  const eventStore = {
    append: vi.fn(async (_id: string, type: string, _actor: unknown, _at: number, payload: Record<string, unknown>) => {
      appended.push({ type, payload });
      return { seq: appended.length };
    }),
  } as unknown as EventStore;
  const projections = {
    getOrLoad: vi.fn(async () => ({ annotations: {}, media: {} })),
  } as unknown as IncidentProjectionManager;
  return { uploads: new PhotoUploads(prisma, eventStore, projections, dir), appended };
}

async function start(uploads: PhotoUploads, full: Buffer) {
  return uploads.start({
    incidentId,
    participantId,
    siteId: 'chemical-site',
    body: {
      clientId: crypto.randomUUID(),
      rawBytes: full.byteLength,
      fullBytes: full.byteLength,
      thumbBytes: thumb.byteLength,
      capturedAt: 1_700_000_000_000,
      lat: 37.39985,
      lng: -121.90015,
      headingDeg: 90,
      caption: 'Gas leak',
    },
  });
}

async function send(uploads: PhotoUploads, upload: Awaited<ReturnType<typeof start>>, part: 'thumb' | 'full', bytes: Buffer, from = 0) {
  for (let offset = from; offset < bytes.byteLength; offset += CHUNK) {
    await uploads.putChunk(upload, part, offset, bytes.subarray(offset, offset + CHUNK));
  }
}

describe('PhotoUploads', () => {
  it('shares on the thumbnail, resumes the full image from its offset, and strips EXIF', async () => {
    const { uploads, appended } = harness();
    const upload = await start(uploads, jpeg);
    expect(upload.meta.nearestFeature).toBe('Building C');
    await send(uploads, upload, 'thumb', thumb);
    await uploads.complete(upload, 'thumb');
    expect(appended.map((event) => event.type)).toEqual(['media.shared']);
    expect((appended[0]!.payload.media as { status: string }).status).toBe('uploading');

    // The link drops after two chunks; a stale retry of chunk 0 is refused with the real offset.
    await send(uploads, upload, 'full', jpeg.subarray(0, CHUNK * 2));
    await expect(uploads.putChunk(upload, 'full', 0, jpeg.subarray(0, CHUNK))).rejects.toMatchObject({ status: 409 });
    await send(uploads, upload, 'full', jpeg, upload.parts.full.received);
    expect(upload.parts.full.chunks).toBe(Math.ceil(jpeg.byteLength / CHUNK));
    await uploads.complete(upload, 'full');
    await uploads.complete(upload, 'full');
    const ready = appended.filter((event) => (event.payload.media as { status: string }).status === 'ready');
    expect(ready).toHaveLength(1);

    const stored = await readFile(join(dir, (ready[0]!.payload.media as { url: string }).url));
    const metadata = await sharp(stored).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(Math.max(metadata.width!, metadata.height!)).toBeLessThanOrEqual(1600);
  });

  it('rejects a program renamed to .jpg on its first chunk', async () => {
    const { uploads } = harness();
    const exe = Buffer.concat([Buffer.from('MZ\x90\x00', 'binary'), Buffer.alloc(2_000)]);
    const upload = await start(uploads, exe);
    const attempt = uploads.putChunk(upload, 'full', 0, exe);
    await expect(attempt).rejects.toMatchObject({ status: 415, message: expect.stringMatching(/not a photo/) });
    await expect(attempt).rejects.toBeInstanceOf(PhotoRejected);
    await expect(uploads.putChunk(upload, 'full', 0, exe)).rejects.toMatchObject({ status: 410 });
  });
});
