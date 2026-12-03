import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MediaRef } from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireIncidentSession } from '../auth/incidentSession.js';

export const VOICE_MAX_MS = 30_000;
/** 30 s of Opus or AAC is well under this. */
export const VOICE_MAX_BYTES = 1_500_000;
const VOICE_MIMES = ['audio/webm', 'audio/mp4', 'audio/ogg'] as const;
type VoiceMime = (typeof VOICE_MIMES)[number];
const EXTENSIONS: Record<VoiceMime, string> = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' };

const metaSchema = z.object({
  durationMs: z.number().int().min(200).max(VOICE_MAX_MS + 1_000),
  capturedAt: z.number().int().positive(),
  waveform: z.array(z.number().min(0).max(1)).max(48).optional(),
  transcript: z.string().trim().min(1).max(1_000).optional(),
});

/** The container the bytes really are, whatever the request claims. */
export function sniffAudio(bytes: Uint8Array): VoiceMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'audio/mp4';
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return 'audio/ogg';
  return null;
}

export class VoiceRejected extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function storeVoiceNote(
  prisma: PrismaClient,
  uploadDir: string,
  incidentId: string,
  body: Buffer,
  rawMeta: unknown,
): Promise<MediaRef> {
  if (body.byteLength === 0 || body.byteLength > VOICE_MAX_BYTES) {
    throw new VoiceRejected(413, 'Voice notes are at most 30 seconds.');
  }
  const mime = sniffAudio(body);
  if (!mime) throw new VoiceRejected(415, 'This is not a voice recording.');
  const meta = metaSchema.safeParse(rawMeta);
  if (!meta.success) throw new VoiceRejected(400, 'Send the duration and time of the recording.');
  const id = randomUUID();
  const relative = join('incidents', incidentId, 'voice', `${id}.${EXTENSIONS[mime]}`);
  await mkdir(join(uploadDir, 'incidents', incidentId, 'voice'), { recursive: true });
  await writeFile(join(uploadDir, relative), body);
  const durationMs = Math.min(meta.data.durationMs, VOICE_MAX_MS);
  await prisma.media.create({
    data: {
      id,
      incidentId,
      kind: 'voice',
      mime,
      bytes: body.byteLength,
      durationMs,
      thumbUrl: relative,
      url: relative,
      capturedAt: BigInt(meta.data.capturedAt),
    },
  });
  return {
    id,
    kind: 'voice',
    mime,
    bytes: body.byteLength,
    durationMs,
    thumbUrl: relative,
    url: relative,
    capturedAt: meta.data.capturedAt,
    ...(meta.data.waveform?.length ? { waveform: meta.data.waveform } : {}),
    ...(meta.data.transcript ? { transcript: meta.data.transcript } : {}),
  };
}

/**
 * `POST /api/incidents/:id/media/voice`: the recording as the raw body, its
 * duration, waveform and transcript in an `x-voice-meta` JSON header. Returns
 * the media reference to attach to a message.
 */
export function registerVoiceRoutes(app: FastifyInstance, prisma: PrismaClient, uploadDir: string): void {
  for (const mime of VOICE_MIMES) {
    app.addContentTypeParser(mime, { parseAs: 'buffer', bodyLimit: VOICE_MAX_BYTES + 1024 }, (_request, body, done) =>
      done(null, body),
    );
  }
  app.post<{ Params: { id: string } }>('/api/incidents/:id/media/voice', {
    preHandler: requireIncidentSession('id', prisma),
    handler: async (request, reply) => {
      const authorization = request.incidentSession;
      if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
      if (authorization.incident.status === 'ended') {
        return reply.code(410).send({ message: 'This incident has ended.' });
      }
      if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ message: 'Send the recording as audio.' });
      let meta: unknown;
      try {
        const header = request.headers['x-voice-meta'];
        meta = JSON.parse(typeof header === 'string' ? decodeURIComponent(header) : '{}');
      } catch {
        return reply.code(400).send({ message: 'Send the duration and time of the recording.' });
      }
      try {
        const media = await storeVoiceNote(prisma, uploadDir, request.params.id, request.body, meta);
        return reply.code(201).send({ media });
      } catch (error) {
        if (error instanceof VoiceRejected) return reply.code(error.status).send({ message: error.message });
        throw error;
      }
    },
  });
}
