import { z } from 'zod';

export const uuidSchema = z.uuid();

export const timestampMsSchema = z.number().int().nonnegative();

export const latitudeSchema = z.number().min(-90).max(90);

export const longitudeSchema = z.number().min(-180).max(180);

export const latLngSchema = z.object({
  lat: latitudeSchema,
  lng: longitudeSchema,
});

export const deviceKindSchema = z.enum(['phone', 'tablet', 'desktop']);

export type Uuid = z.infer<typeof uuidSchema>;
export type TimestampMs = z.infer<typeof timestampMsSchema>;
export type LatLng = z.infer<typeof latLngSchema>;
export type DeviceKind = z.infer<typeof deviceKindSchema>;
