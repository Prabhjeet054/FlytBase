import { z } from 'zod';
import {
  droneRequestKindSchema,
  droneRequestStatusSchema,
  droneRequestTargetSchema,
} from './schemas/drone-request.js';
import {
  latitudeSchema,
  longitudeSchema,
  timestampMsSchema,
  uuidSchema,
} from './schemas/primitives.js';
import { telemetryValueSchema } from './schemas/telemetry.js';

export const CSI_VERSION = 'csi/1' as const;
export const CSI_VIDEO_HEADER_BYTES = 64 as const;
export const CSI_VIDEO_MAGIC = 'CSI1' as const;

export const CSI_DRONE_EVENT_KINDS = [
  'battery_low',
  'rth_started',
  'landed',
  'took_off',
  'link_lost',
  'link_restored',
  'detection',
  'mission_started',
  'mission_done',
] as const;

export const CSI_DETECTION_LABELS = ['person', 'hotspot', 'vehicle'] as const;

export const csiStreamIdSchema = z
  .string()
  .min(1)
  .max(16)
  .refine((val) => utf8Encode(val).byteLength <= 16, {
    message: 'streamId must fit within 16 UTF-8 bytes',
  });

export const csiStreamKindSchema = z.enum(['rgb', 'thermal']);

export const csiDroneStreamDescriptorSchema = z.object({
  streamId: csiStreamIdSchema,
  kind: csiStreamKindSchema,
  width: z.number().int().positive().max(0xffff),
  height: z.number().int().positive().max(0xffff),
  fovHDeg: z.number().positive(),
  fovVDeg: z.number().positive(),
});

export const csiSimHelloSchema = z.object({
  type: z.literal('sim.hello'),
  messageId: z.string().min(1).optional(),
  simulatorId: z.string().min(1),
  version: z.literal(CSI_VERSION),
  name: z.string().min(1),
});

export const csiDroneRegisterSchema = z.object({
  type: z.literal('drone.register'),
  messageId: z.string().min(1).optional(),
  droneId: uuidSchema,
  name: z.string().min(1),
  model: z.string().min(1),
  capabilities: z.array(z.string().min(1)),
  streams: z.array(csiDroneStreamDescriptorSchema),
});

export const csiDronePositionSchema = z.object({
  lat: latitudeSchema,
  lng: longitudeSchema,
  altM: z.number().finite(),
  headingDeg: z.number().min(0).max(360),
});

export const csiDroneCameraSchema = z.object({
  streamId: csiStreamIdSchema,
  gimbalPitchDeg: z.number().min(-180).max(180),
  gimbalYawDeg: z.number().min(-360).max(360),
  zoom: z.number().positive(),
});

export const csiDroneTelemetrySchema = z.object({
  type: z.literal('drone.telemetry'),
  messageId: z.string().min(1).optional(),
  droneId: uuidSchema,
  capturedAt: timestampMsSchema,
  position: csiDronePositionSchema,
  camera: csiDroneCameraSchema.optional(),
  fields: z.record(z.string().min(1), telemetryValueSchema),
});

export const csiDroneEventSeveritySchema = z.enum(['ok', 'info', 'warn', 'warning', 'critical']);

export const csiDroneEventKindSchema = z.string().min(1);

export const csiDroneEventSchema = z.object({
  type: z.literal('drone.event'),
  messageId: z.string().min(1).optional(),
  droneId: uuidSchema,
  capturedAt: timestampMsSchema,
  kind: csiDroneEventKindSchema,
  severity: csiDroneEventSeveritySchema,
  message: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const csiDetectionBboxSchema = z.union([
  z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  }),
  z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
]);

export const csiDroneDetectionSchema = z.object({
  type: z.literal('drone.detection'),
  messageId: z.string().min(1).optional(),
  droneId: uuidSchema,
  capturedAt: timestampMsSchema,
  streamId: csiStreamIdSchema,
  label: z.string().min(1),
  confidence: z.number().min(0).max(1),
  lat: latitudeSchema,
  lng: longitudeSchema,
  bbox: csiDetectionBboxSchema.optional(),
});

export const csiDroneUnregisterSchema = z.object({
  type: z.literal('drone.unregister'),
  messageId: z.string().min(1).optional(),
  droneId: uuidSchema,
});

export const csiSimToServerMessageSchema = z.discriminatedUnion('type', [
  csiSimHelloSchema,
  csiDroneRegisterSchema,
  csiDroneTelemetrySchema,
  csiDroneEventSchema,
  csiDroneDetectionSchema,
  csiDroneUnregisterSchema,
]);

export const csiServerAckSchema = z.object({
  type: z.literal('server.ack'),
  ackType: z.string().min(1),
  messageId: z.string().min(1).optional(),
  droneId: uuidSchema.optional(),
  ok: z.boolean(),
  code: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  serverTime: timestampMsSchema,
});

export const csiServerRequestNotifySchema = z.object({
  type: z.literal('server.request.notify'),
  incidentId: uuidSchema,
  requestId: uuidSchema,
  kind: droneRequestKindSchema,
  target: droneRequestTargetSchema,
  note: z.string().optional(),
  assignedDroneId: uuidSchema.optional(),
  /** open when created; accepted when the drone team assigned a drone (the cockpit flies it). */
  status: droneRequestStatusSchema.optional(),
  targetLabel: z.string().optional(),
  createdAt: timestampMsSchema,
});

export const csiServerToSimMessageSchema = z.discriminatedUnion('type', [
  csiServerAckSchema,
  csiServerRequestNotifySchema,
]);

export const csiVideoFrameHeaderSchema = z.object({
  droneId: uuidSchema,
  streamId: csiStreamIdSchema,
  frameNo: z.number().int().nonnegative().max(0xffff_ffff),
  capturedAt: timestampMsSchema,
  width: z.number().int().positive().max(0xffff),
  height: z.number().int().positive().max(0xffff),
  mime: z
    .string()
    .min(1)
    .max(12)
    .refine((val) => utf8Encode(val).byteLength <= 12, {
      message: 'mime must fit within 12 UTF-8 bytes',
    }),
});

export type CsiStreamDescriptor = z.infer<typeof csiDroneStreamDescriptorSchema>;
export type CsiSimHello = z.infer<typeof csiSimHelloSchema>;
export type CsiDroneRegister = z.infer<typeof csiDroneRegisterSchema>;
export type CsiDronePosition = z.infer<typeof csiDronePositionSchema>;
export type CsiDroneCamera = z.infer<typeof csiDroneCameraSchema>;
export type CsiDroneTelemetry = z.infer<typeof csiDroneTelemetrySchema>;
export type CsiDroneEvent = z.infer<typeof csiDroneEventSchema>;
export type CsiDroneDetection = z.infer<typeof csiDroneDetectionSchema>;
export type CsiDroneUnregister = z.infer<typeof csiDroneUnregisterSchema>;
export type CsiSimToServerMessage = z.infer<typeof csiSimToServerMessageSchema>;
export type CsiServerAck = z.infer<typeof csiServerAckSchema>;
export type CsiServerRequestNotify = z.infer<typeof csiServerRequestNotifySchema>;
export type CsiServerToSimMessage = z.infer<typeof csiServerToSimMessageSchema>;
export type CsiVideoFrameHeader = z.infer<typeof csiVideoFrameHeaderSchema>;

function utf8Encode(value: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    let code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const low = value.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + (((code - 0xd800) << 10) | (low - 0xdc00));
        i += 1;
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return Uint8Array.from(bytes);
}

function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength;) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.byteLength) {
      const b1 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.byteLength) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.byteLength) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp =
        (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += '\ufffd';
    }
  }
  return out;
}

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '').toLowerCase();
  if (hex.length !== 32 || !/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(`Invalid UUID: ${uuid}`);
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToUuid(bytes: Uint8Array): string {
  if (bytes.byteLength !== 16) {
    throw new Error('UUID bytes must be length 16');
  }
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function writeFixedUtf8(target: Uint8Array, offset: number, length: number, value: string): void {
  const encoded = utf8Encode(value);
  if (encoded.byteLength > length) {
    throw new Error(`String "${value}" exceeds fixed field size ${length}`);
  }
  target.fill(0, offset, offset + length);
  target.set(encoded, offset);
}

function readFixedUtf8(source: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const maxEnd = offset + length;
  while (end < maxEnd && source[end] !== 0) {
    end += 1;
  }
  return utf8Decode(source.subarray(offset, end));
}

export function encodeCsiVideoFrame(
  rawHeader: CsiVideoFrameHeader,
  payloadBytes: Uint8Array,
): Uint8Array {
  const header = csiVideoFrameHeaderSchema.parse(rawHeader);
  if (payloadBytes.byteLength === 0) {
    throw new Error('Video frame payload must be non-empty');
  }

  const frame = new Uint8Array(CSI_VIDEO_HEADER_BYTES + payloadBytes.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

  writeFixedUtf8(frame, 0, 4, CSI_VIDEO_MAGIC);
  frame.set(uuidToBytes(header.droneId), 4);
  writeFixedUtf8(frame, 20, 16, header.streamId);
  view.setUint32(36, header.frameNo, false);
  view.setBigUint64(40, BigInt(header.capturedAt), false);
  view.setUint16(48, header.width, false);
  view.setUint16(50, header.height, false);
  writeFixedUtf8(frame, 52, 12, header.mime);
  frame.set(payloadBytes, CSI_VIDEO_HEADER_BYTES);

  return frame;
}

export function decodeCsiVideoFrame(rawFrame: Uint8Array | ArrayBuffer): {
  header: CsiVideoFrameHeader;
  payload: Uint8Array;
} {
  const bytes = rawFrame instanceof Uint8Array ? rawFrame : new Uint8Array(rawFrame);
  if (bytes.byteLength <= CSI_VIDEO_HEADER_BYTES) {
    throw new Error('CSI binary video frame truncated: missing 64-byte header or payload');
  }

  const magic = readFixedUtf8(bytes, 0, 4);
  if (magic !== CSI_VIDEO_MAGIC) {
    throw new Error(`Invalid CSI binary video magic "${magic}"`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const candidate = {
    droneId: bytesToUuid(bytes.subarray(4, 20)),
    streamId: readFixedUtf8(bytes, 20, 16),
    frameNo: view.getUint32(36, false),
    capturedAt: Number(view.getBigUint64(40, false)),
    width: view.getUint16(48, false),
    height: view.getUint16(50, false),
    mime: readFixedUtf8(bytes, 52, 12),
  };

  const header = csiVideoFrameHeaderSchema.parse(candidate);
  const payload = bytes.subarray(CSI_VIDEO_HEADER_BYTES);
  return { header, payload };
}
