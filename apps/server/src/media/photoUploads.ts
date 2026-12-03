import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import {
  PHOTO_LIMITS,
  latitudeSchema,
  longitudeSchema,
  nearestSiteFeature,
  sniffImageType,
  uuidSchema,
  zoneContainsPoint,
  type MediaRef,
} from '@lir/shared';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { z } from 'zod';
import { requireIncidentSession } from '../auth/incidentSession.js';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import { getSite } from '../sites.js';

export const PHOTO_PARTS = ['thumb', 'full'] as const;
export type PhotoPart = (typeof PHOTO_PARTS)[number];

export const photoUploadInitSchema = z
  .object({
    clientId: uuidSchema,
    rawBytes: z.number().int().positive(),
    fullBytes: z.number().int().positive().max(PHOTO_LIMITS.fullMaxBytes),
    thumbBytes: z.number().int().positive().max(PHOTO_LIMITS.thumbMaxBytes),
    capturedAt: z.number().int().nonnegative(),
    lat: latitudeSchema,
    lng: longitudeSchema,
    accuracyM: z.number().nonnegative().max(100_000).optional(),
    headingDeg: z.number().min(0).max(360).optional(),
    caption: z.string().trim().min(1).max(500).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  })
  .strict();

export type PhotoUploadInit = z.infer<typeof photoUploadInitSchema>;

interface PartState {
  total: number;
  received: number;
  chunks: number;
  done: boolean;
}

export interface PhotoUpload {
  uploadId: string;
  mediaId: string;
  incidentId: string;
  participantId: string;
  meta: PhotoUploadInit & { nearestFeature?: string; zones?: string[] };
  parts: Record<PhotoPart, PartState>;
  status: 'receiving' | 'uploading' | 'ready' | 'failed';
  media?: MediaRef;
  important?: boolean;
}

export class PhotoRejected extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Resumable photo uploads. The thumbnail and the full image are uploaded as two
 * parts in 64 KB chunks at explicit offsets, so a client that lost its link asks
 * how much arrived and continues from there. The thumbnail completing shares the
 * photo (status 'uploading'); the full image completing marks it 'ready'.
 */
export class PhotoUploads {
  private readonly uploads = new Map<string, PhotoUpload>();
  private readonly byClientId = new Map<string, string>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly eventStore: EventStore,
    private readonly projections: IncidentProjectionManager,
    private readonly uploadDir: string,
  ) {}

  get(incidentId: string, uploadId: string): PhotoUpload {
    const upload = this.uploads.get(uploadId);
    if (!upload || upload.incidentId !== incidentId) throw new PhotoRejected(404, 'Upload not found.');
    return upload;
  }

  private partPath(upload: PhotoUpload, part: PhotoPart) {
    return join(this.uploadDir, 'incidents', upload.incidentId, 'uploads', `${upload.uploadId}.${part}`);
  }

  async start(input: {
    incidentId: string;
    participantId: string;
    siteId: string | null;
    body: PhotoUploadInit;
  }): Promise<PhotoUpload> {
    const existing = this.byClientId.get(`${input.incidentId}:${input.body.clientId}`);
    if (existing) {
      const upload = this.uploads.get(existing);
      if (upload && upload.participantId === input.participantId) return upload;
    }
    if (input.body.rawBytes > PHOTO_LIMITS.rawMaxBytes) {
      throw new PhotoRejected(413, 'This photo is larger than 15 MB.');
    }
    const point = { lat: input.body.lat, lng: input.body.lng };
    const site = input.siteId ? getSite(input.siteId) : undefined;
    const nearest = site ? nearestSiteFeature(site.features, point) : null;
    const state = await this.projections.getOrLoad(input.incidentId);
    const zones = Object.values(state.annotations)
      .filter(
        (annotation) =>
          annotation.status === 'active' &&
          ['no_go', 'hazard', 'incident_area', 'search_sector'].includes(annotation.category) &&
          zoneContainsPoint(annotation, point),
      )
      .map((annotation) => annotation.callsign ?? annotation.label);
    const upload: PhotoUpload = {
      uploadId: randomUUID(),
      mediaId: randomUUID(),
      incidentId: input.incidentId,
      participantId: input.participantId,
      meta: {
        ...input.body,
        ...(nearest ? { nearestFeature: nearest.label } : {}),
        ...(zones.length ? { zones } : {}),
      },
      parts: {
        thumb: { total: input.body.thumbBytes, received: 0, chunks: 0, done: false },
        full: { total: input.body.fullBytes, received: 0, chunks: 0, done: false },
      },
      status: 'receiving',
    };
    await mkdir(join(this.uploadDir, 'incidents', input.incidentId, 'uploads'), { recursive: true });
    await writeFile(this.partPath(upload, 'thumb'), Buffer.alloc(0));
    await writeFile(this.partPath(upload, 'full'), Buffer.alloc(0));
    this.uploads.set(upload.uploadId, upload);
    this.byClientId.set(`${input.incidentId}:${input.body.clientId}`, upload.uploadId);
    return upload;
  }

  async putChunk(upload: PhotoUpload, part: PhotoPart, offset: number, chunk: Buffer) {
    const state = upload.parts[part];
    if (upload.status === 'failed') throw new PhotoRejected(410, 'This upload was rejected.');
    if (state.done) return state;
    if (offset !== state.received) {
      throw new PhotoRejected(409, `Expected offset ${state.received}.`);
    }
    if (chunk.byteLength === 0 || chunk.byteLength > PHOTO_LIMITS.chunkBytes) {
      throw new PhotoRejected(400, 'Chunks must be between 1 byte and 64 KB.');
    }
    if (state.received + chunk.byteLength > state.total) {
      throw new PhotoRejected(400, 'More bytes than announced.');
    }
    if (offset === 0 && !sniffImageType(chunk.subarray(0, 16))) {
      await this.fail(upload);
      throw new PhotoRejected(415, 'This file is not a photo. Choose a JPEG, PNG, WebP or HEIC image.');
    }
    await appendFile(this.partPath(upload, part), chunk);
    state.received += chunk.byteLength;
    state.chunks += 1;
    return state;
  }

  private async fail(upload: PhotoUpload) {
    upload.status = 'failed';
    await Promise.all(PHOTO_PARTS.map((part) => rm(this.partPath(upload, part), { force: true })));
  }

  /** Finish one part: validate by content, re-encode without metadata, store, share. */
  async complete(upload: PhotoUpload, part: PhotoPart, now = Date.now()) {
    const state = upload.parts[part];
    if (state.done) return upload;
    if (state.received !== state.total) {
      throw new PhotoRejected(409, `Only ${state.received} of ${state.total} bytes arrived.`);
    }
    if (part === 'full' && !upload.parts.thumb.done) {
      throw new PhotoRejected(409, 'Send the thumbnail first.');
    }
    const raw = await readFile(this.partPath(upload, part));
    if (!sniffImageType(raw.subarray(0, 16))) {
      await this.fail(upload);
      throw new PhotoRejected(415, 'This file is not a photo. Choose a JPEG, PNG, WebP or HEIC image.');
    }
    const edge = part === 'thumb' ? PHOTO_LIMITS.thumbLongEdgePx : PHOTO_LIMITS.fullLongEdgePx;
    let encoded: { data: Buffer; info: sharp.OutputInfo };
    try {
      // Re-encoding drops every EXIF/XMP block; location lives in our own metadata.
      encoded = await sharp(raw, { limitInputPixels: 50_000_000 })
        .rotate()
        .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: part === 'thumb' ? 70 : 80, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
    } catch {
      await this.fail(upload);
      throw new PhotoRejected(415, 'This photo could not be read.');
    }
    const relative = join('incidents', upload.incidentId, 'photos', `${upload.mediaId}-${part}.jpg`);
    await mkdir(join(this.uploadDir, 'incidents', upload.incidentId, 'photos'), { recursive: true });
    await writeFile(join(this.uploadDir, relative), encoded.data);
    await rm(this.partPath(upload, part), { force: true });
    state.done = true;

    const { meta } = upload;
    if (part === 'thumb') {
      upload.media = {
        id: upload.mediaId,
        kind: 'photo',
        mime: 'image/jpeg',
        bytes: encoded.data.byteLength,
        width: encoded.info.width,
        height: encoded.info.height,
        thumbUrl: relative,
        url: relative,
        lat: meta.lat,
        lng: meta.lng,
        ...(meta.headingDeg !== undefined ? { headingDeg: meta.headingDeg } : {}),
        capturedAt: meta.capturedAt,
        status: 'uploading',
        ...(meta.accuracyM !== undefined ? { accuracyM: meta.accuracyM } : {}),
        ...(meta.nearestFeature ? { nearestFeature: meta.nearestFeature } : {}),
        ...(meta.zones ? { zones: meta.zones } : {}),
        ...(meta.caption ? { caption: meta.caption } : {}),
        ...(meta.tags?.length ? { tags: meta.tags } : {}),
      };
      await this.prisma.media.create({
        data: {
          id: upload.mediaId,
          incidentId: upload.incidentId,
          kind: 'photo',
          mime: 'image/jpeg',
          bytes: encoded.data.byteLength,
          width: encoded.info.width,
          height: encoded.info.height,
          thumbUrl: relative,
          url: relative,
          lat: meta.lat,
          lng: meta.lng,
          headingDeg: meta.headingDeg ?? null,
          capturedAt: BigInt(meta.capturedAt),
        },
      });
      upload.status = 'uploading';
    } else {
      upload.media = {
        ...upload.media!,
        url: relative,
        bytes: encoded.data.byteLength,
        width: encoded.info.width,
        height: encoded.info.height,
        status: 'ready',
      };
      await this.prisma.media.update({
        where: { id: upload.mediaId },
        data: {
          url: relative,
          bytes: encoded.data.byteLength,
          width: encoded.info.width,
          height: encoded.info.height,
        },
      });
      upload.status = 'ready';
    }
    await this.share(upload, now);
    return upload;
  }

  private async share(upload: PhotoUpload, now: number) {
    await this.eventStore.append(
      upload.incidentId,
      'media.shared',
      { kind: 'participant', id: upload.participantId },
      now,
      {
        incidentId: upload.incidentId,
        sharedBy: upload.participantId,
        media: { ...upload.media!, ...(upload.important ? { important: true } : {}) },
        ...(upload.meta.caption ? { caption: upload.meta.caption } : {}),
      },
    );
  }

  /**
   * "Mark as important": an urgent message (with the photo) to command and the
   * chosen teams, plus a critical alert in the log.
   */
  async markImportant(input: {
    incidentId: string;
    mediaId: string;
    participantId: string;
    groups: readonly string[];
    now?: number;
  }) {
    const now = input.now ?? Date.now();
    const upload = [...this.uploads.values()].find(
      (item) => item.mediaId === input.mediaId && item.incidentId === input.incidentId,
    );
    const state = await this.projections.getOrLoad(input.incidentId);
    const media = upload?.media ?? state.media[input.mediaId];
    if (!media) throw new PhotoRejected(404, 'Photo not found.');
    const sharedBy = upload?.participantId ?? state.media[input.mediaId]?.sharedBy;
    if (sharedBy !== input.participantId) {
      throw new PhotoRejected(403, 'Only the person who took the photo can mark it important.');
    }
    const participants = await this.prisma.participant.findMany({
      where: { incidentId: input.incidentId, leftAt: null },
      select: { id: true, role: true, team: true },
    });
    const recipients = participants
      .filter(
        (participant) =>
          participant.id !== input.participantId &&
          (participant.role === 'owner' ||
            participant.role === 'commander' ||
            (participant.team !== null && input.groups.includes(participant.team))),
      )
      .map((participant) => participant.id);
    const caption = media.caption ?? 'Photo from the field';
    const place = media.nearestFeature ? ` near ${media.nearestFeature}` : '';
    const actor = { kind: 'participant' as const, id: input.participantId };
    const important: MediaRef = { ...stripState(media), important: true };
    if (upload) {
      upload.important = true;
      upload.media = important;
    }
    await this.eventStore.append(input.incidentId, 'media.shared', actor, now, {
      incidentId: input.incidentId,
      sharedBy: input.participantId,
      media: important,
      ...(media.caption ? { caption: media.caption } : {}),
    });
    await this.eventStore.append(input.incidentId, 'alert.raised', { kind: 'system', id: 'photos' }, now, {
      id: randomUUID(),
      kind: 'custom',
      severity: 'critical',
      subject: { participantId: input.participantId },
      message: `Important photo${place}: ${caption}`,
      createdAt: now,
    });
    if (recipients.length > 0) {
      const messageId = randomUUID();
      await this.eventStore.append(input.incidentId, 'message.sent', actor, now, {
        id: messageId,
        incidentId: input.incidentId,
        from: input.participantId,
        audience: { type: 'direct', participantIds: recipients },
        priority: 'urgent',
        requiresAck: true,
        body: `Important photo${place}: ${caption}`,
        attachments: [important],
        context: {
          ...(media.lat !== undefined ? { lat: media.lat } : {}),
          ...(media.lng !== undefined ? { lng: media.lng } : {}),
        },
        clientId: messageId,
        createdAt: now,
        recipients: [...recipients].sort(),
        audienceLabel: 'Command',
      });
    }
    return { recipients: recipients.length };
  }
}

function stripState(media: MediaRef & Partial<{ incidentId: string; sharedBy: string; sharedAt: number }>): MediaRef {
  const { incidentId: _incidentId, sharedBy: _sharedBy, sharedAt: _sharedAt, ...rest } = media;
  void [_incidentId, _sharedBy, _sharedAt];
  return rest;
}

function progress(upload: PhotoUpload) {
  return {
    uploadId: upload.uploadId,
    mediaId: upload.mediaId,
    status: upload.status,
    chunkBytes: PHOTO_LIMITS.chunkBytes,
    parts: upload.parts,
    nearestFeature: upload.meta.nearestFeature ?? null,
  };
}

export function registerPhotoRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  eventStore: EventStore,
  projections: IncidentProjectionManager,
  uploadDir: string,
): PhotoUploads {
  const uploads = new PhotoUploads(prisma, eventStore, projections, uploadDir);
  const partSchema = z.enum(PHOTO_PARTS);

  function send(reply: { code: (status: number) => { send: (body: unknown) => unknown } }, error: unknown) {
    if (error instanceof PhotoRejected) return reply.code(error.status).send({ message: error.message });
    throw error;
  }

  {
    const scope = app;
    // Raw chunk bodies; no other route accepts application/octet-stream.
    scope.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: PHOTO_LIMITS.chunkBytes + 1024 },
      (_request, body, done) => done(null, body),
    );

    scope.post<{ Params: { id: string } }>('/api/incidents/:id/media/uploads', {
      preHandler: requireIncidentSession('id', prisma),
      handler: async (request, reply) => {
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        if (authorization.incident.status === 'ended') {
          return reply.code(410).send({ message: 'This incident has ended.' });
        }
        const parsed = photoUploadInitSchema.safeParse(request.body);
        if (!parsed.success) {
          const tooBig = parsed.error.issues.some((issue) => issue.code === 'too_big');
          return reply
            .code(tooBig ? 413 : 400)
            .send({ message: tooBig ? 'This photo is too large to send.' : 'Describe the photo upload.' });
        }
        try {
          const upload = await uploads.start({
            incidentId: authorization.incident.id,
            participantId: authorization.participant.id,
            siteId: authorization.incident.siteId,
            body: parsed.data,
          });
          return reply.code(201).send(progress(upload));
        } catch (error) {
          return send(reply, error);
        }
      },
    });

    scope.get<{ Params: { id: string; uploadId: string } }>('/api/incidents/:id/media/uploads/:uploadId', {
      preHandler: requireIncidentSession('id', prisma),
      handler: async (request, reply) => {
        try {
          return progress(uploads.get(request.params.id, request.params.uploadId));
        } catch (error) {
          return send(reply, error);
        }
      },
    });

    scope.put<{ Params: { id: string; uploadId: string; part: string }; Querystring: { offset?: string } }>(
      '/api/incidents/:id/media/uploads/:uploadId/:part',
      {
        preHandler: requireIncidentSession('id', prisma),
        handler: async (request, reply) => {
          const part = partSchema.safeParse(request.params.part);
          const offset = Number(request.query.offset ?? Number.NaN);
          if (!part.success || !Number.isInteger(offset) || offset < 0 || !Buffer.isBuffer(request.body)) {
            return reply.code(400).send({ message: 'Send a chunk with a part and an offset.' });
          }
          try {
            const upload = uploads.get(request.params.id, request.params.uploadId);
            if (upload.participantId !== request.incidentSession?.participant.id) {
              return reply.code(403).send({ message: 'This is not your upload.' });
            }
            await uploads.putChunk(upload, part.data, offset, request.body);
            return progress(upload);
          } catch (error) {
            if (error instanceof PhotoRejected && error.status === 409) {
              const upload = uploads.get(request.params.id, request.params.uploadId);
              return reply.code(409).send({ message: error.message, ...progress(upload) });
            }
            return send(reply, error);
          }
        },
      },
    );

    scope.post<{ Params: { id: string; uploadId: string; part: string } }>(
      '/api/incidents/:id/media/uploads/:uploadId/:part/complete',
      {
        preHandler: requireIncidentSession('id', prisma),
        handler: async (request, reply) => {
          const part = partSchema.safeParse(request.params.part);
          if (!part.success) return reply.code(400).send({ message: 'Unknown upload part.' });
          try {
            const upload = uploads.get(request.params.id, request.params.uploadId);
            if (upload.participantId !== request.incidentSession?.participant.id) {
              return reply.code(403).send({ message: 'This is not your upload.' });
            }
            await uploads.complete(upload, part.data);
            return progress(upload);
          } catch (error) {
            return send(reply, error);
          }
        },
      },
    );

    scope.post<{ Params: { id: string; mediaId: string } }>('/api/incidents/:id/media/:mediaId/important', {
      preHandler: requireIncidentSession('id', prisma),
      handler: async (request, reply) => {
        const authorization = request.incidentSession;
        if (!authorization) return reply.code(401).send({ message: 'Incident session required.' });
        const body = z
          .object({ groups: z.array(z.string().trim().min(1).max(60)).max(10).default([]) })
          .safeParse(request.body ?? {});
        if (!body.success || !uuidSchema.safeParse(request.params.mediaId).success) {
          return reply.code(400).send({ message: 'Choose who should see this photo.' });
        }
        try {
          return await uploads.markImportant({
            incidentId: authorization.incident.id,
            mediaId: request.params.mediaId,
            participantId: authorization.participant.id,
            groups: body.data.groups,
          });
        } catch (error) {
          return send(reply, error);
        }
      },
    });
  }
  return uploads;
}
