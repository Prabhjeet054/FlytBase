import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { latitudeSchema, longitudeSchema, type MediaRef, uuidSchema } from '@lir/shared';
import { z } from 'zod';
import type { EventStore } from '../events/eventStore.js';

export const shareSnapshotBodySchema = z
  .object({
    droneId: uuidSchema,
    streamKind: z.enum(['rgb', 'thermal']),
    capturedAt: z.number().int().nonnegative(),
    jpegBase64: z.string().min(16).max(3_000_000),
    lat: latitudeSchema,
    lng: longitudeSchema,
    headingDeg: z.number().min(0).max(360).optional(),
    caption: z.string().trim().min(1).max(500),
    width: z.number().int().positive().max(4096).optional(),
    height: z.number().int().positive().max(4096).optional(),
    footprint: z
      .array(z.object({ lat: latitudeSchema, lng: longitudeSchema }))
      .min(3)
      .max(8)
      .optional(),
    pose: z
      .object({
        lat: latitudeSchema,
        lng: longitudeSchema,
        altM: z.number().nonnegative(),
        headingDeg: z.number().min(0).max(360),
        gimbalPitchDeg: z.number(),
        gimbalYawDeg: z.number(),
        fovHDeg: z.number().positive(),
        fovVDeg: z.number().positive(),
        zoom: z.number().positive(),
        streamKind: z.enum(['rgb', 'thermal']),
      })
      .optional(),
  })
  .strict();

export type ShareSnapshotBody = z.infer<typeof shareSnapshotBodySchema>;

export function snapshotRecords(input: {
  body: ShareSnapshotBody;
  incidentId: string;
  participantId: string;
  mediaId: string;
  relativePath: string;
  bytes: number;
  messageId: string;
  now: number;
}): {
  media: MediaRef;
  mediaPayload: Record<string, unknown>;
  messagePayload: Record<string, unknown>;
} {
  const { body } = input;
  const media: MediaRef = {
    id: input.mediaId,
    kind: 'snapshot',
    mime: 'image/jpeg',
    bytes: input.bytes,
    ...(body.width !== undefined ? { width: body.width } : {}),
    ...(body.height !== undefined ? { height: body.height } : {}),
    thumbUrl: input.relativePath,
    url: input.relativePath,
    lat: body.lat,
    lng: body.lng,
    ...(body.headingDeg !== undefined ? { headingDeg: body.headingDeg } : {}),
    capturedAt: body.capturedAt,
  };
  return {
    media,
    mediaPayload: {
      incidentId: input.incidentId,
      sharedBy: input.participantId,
      media,
      caption: body.caption,
      ...(body.footprint ? { footprint: body.footprint } : {}),
      ...(body.pose ? { pose: body.pose } : {}),
    },
    messagePayload: {
      id: input.messageId,
      incidentId: input.incidentId,
      from: input.participantId,
      audience: { type: 'all' },
      priority: 'normal',
      requiresAck: false,
      body: body.caption,
      attachments: [media],
      context: { lat: body.lat, lng: body.lng, droneId: body.droneId, timelineAt: body.capturedAt },
      clientId: input.messageId,
      createdAt: input.now,
    },
  };
}

export async function shareSnapshot(input: {
  prisma: PrismaClient;
  eventStore: EventStore;
  uploadDir: string;
  incidentId: string;
  participantId: string;
  body: ShareSnapshotBody;
  now?: number;
}): Promise<{ mediaId: string; messageId: string }> {
  const jpeg = Buffer.from(input.body.jpegBase64, 'base64');
  if (jpeg.byteLength < 32) {
    throw new Error('Snapshot image was empty.');
  }
  const now = input.now ?? Date.now();
  const mediaId = randomUUID();
  const messageId = randomUUID();
  const relativePath = join('incidents', input.incidentId, 'snapshots', `${mediaId}.jpg`);
  await mkdir(join(input.uploadDir, 'incidents', input.incidentId, 'snapshots'), {
    recursive: true,
  });
  await writeFile(join(input.uploadDir, relativePath), jpeg);
  const records = snapshotRecords({
    body: input.body,
    incidentId: input.incidentId,
    participantId: input.participantId,
    mediaId,
    relativePath,
    bytes: jpeg.byteLength,
    messageId,
    now,
  });
  await input.prisma.media.create({
    data: {
      id: mediaId,
      incidentId: input.incidentId,
      kind: 'snapshot',
      mime: 'image/jpeg',
      bytes: jpeg.byteLength,
      width: input.body.width ?? null,
      height: input.body.height ?? null,
      thumbUrl: relativePath,
      url: relativePath,
      lat: input.body.lat,
      lng: input.body.lng,
      headingDeg: input.body.headingDeg ?? null,
      capturedAt: BigInt(input.body.capturedAt),
    },
  });
  const actor = { kind: 'participant' as const, id: input.participantId };
  await input.eventStore.append(input.incidentId, 'media.shared', actor, now, records.mediaPayload);
  await input.eventStore.append(
    input.incidentId,
    'message.sent',
    actor,
    now,
    records.messagePayload,
  );
  return { mediaId, messageId };
}
