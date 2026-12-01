import { z } from 'zod';

const geoPositionSchema = z.array(z.number()).min(2).max(3);

export const pointGeometrySchema = z.object({
  type: z.literal('Point'),
  coordinates: geoPositionSchema,
});

export const lineStringGeometrySchema = z.object({
  type: z.literal('LineString'),
  coordinates: z.array(geoPositionSchema).min(2),
});

export const polygonGeometrySchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z.array(z.array(geoPositionSchema).min(4)).min(1),
});

export const geometrySchema = z.discriminatedUnion('type', [
  pointGeometrySchema,
  lineStringGeometrySchema,
  polygonGeometrySchema,
]);

export type PointGeometry = z.infer<typeof pointGeometrySchema>;
export type LineStringGeometry = z.infer<typeof lineStringGeometrySchema>;
export type PolygonGeometry = z.infer<typeof polygonGeometrySchema>;
export type Geometry = z.infer<typeof geometrySchema>;
