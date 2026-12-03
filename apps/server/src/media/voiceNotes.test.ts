import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceRejected, sniffAudio, storeVoiceNote } from './voiceNotes.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 2, 3, 4, 5, 6]);
const MP4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0, 0]);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lir-voice-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('voice notes', () => {
  it('recognises Opus/WebM and AAC/MP4 by their bytes', () => {
    expect(sniffAudio(WEBM)).toBe('audio/webm');
    expect(sniffAudio(MP4)).toBe('audio/mp4');
    expect(sniffAudio(Buffer.from('MZ this is not audio'))).toBeNull();
  });

  it('stores the recording and returns a voice media reference', async () => {
    const create = vi.fn(async () => ({}));
    const prisma = { media: { create } } as unknown as PrismaClient;
    const media = await storeVoiceNote(prisma, dir, incidentId, MP4, {
      durationMs: 3_050,
      capturedAt: 1_700_000_000_000,
      waveform: [0.1, 0.8],
      transcript: 'Hydrant four is dry',
    });
    expect(media).toMatchObject({ kind: 'voice', mime: 'audio/mp4', durationMs: 3_050, transcript: 'Hydrant four is dry' });
    expect(await readFile(join(dir, media.url))).toEqual(MP4);
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'voice', durationMs: 3_050 }) });
  });

  it('refuses things that are not recordings, and missing metadata', async () => {
    const prisma = { media: { create: vi.fn() } } as unknown as PrismaClient;
    await expect(storeVoiceNote(prisma, dir, incidentId, Buffer.from('not audio at all'), { durationMs: 3_000, capturedAt: 1 })).rejects.toMatchObject({ status: 415 });
    await expect(storeVoiceNote(prisma, dir, incidentId, WEBM, {})).rejects.toBeInstanceOf(VoiceRejected);
  });
});
