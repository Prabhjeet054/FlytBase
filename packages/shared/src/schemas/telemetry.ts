import { z } from 'zod';
import { timestampMsSchema, uuidSchema } from './primitives.js';

export const telemetrySeveritySchema = z.enum(['ok', 'warn', 'critical']);

export const telemetryValueSchema = z.object({
  value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
  unit: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  severity: telemetrySeveritySchema.optional(),
});

/** Camera pose carried with a telemetry sample so the map can draw the ground footprint. */
export const droneCameraViewSchema = z.object({
  altM: z.number().finite(),
  headingDeg: z.number().finite(),
  gimbalPitchDeg: z.number().finite(),
  gimbalYawDeg: z.number().finite(),
  fovHDeg: z.number().positive(),
  fovVDeg: z.number().positive(),
  zoom: z.number().positive(),
  streamKind: z.enum(['rgb', 'thermal']),
});

/** Field names are open. FR-3.3: telemetry is not a fixed column set. */
export const telemetrySchema = z.object({
  droneId: uuidSchema,
  capturedAt: timestampMsSchema,
  receivedAt: timestampMsSchema,
  fields: z.record(z.string(), telemetryValueSchema),
  camera: droneCameraViewSchema.optional(),
});

export type TelemetrySeverity = z.infer<typeof telemetrySeveritySchema>;
export type TelemetryValue = z.infer<typeof telemetryValueSchema>;
export type DroneCameraView = z.infer<typeof droneCameraViewSchema>;
export type Telemetry = z.infer<typeof telemetrySchema>;
