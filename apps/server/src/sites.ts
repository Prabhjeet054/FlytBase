import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const coordinateSchema = z.tuple([z.number(), z.number()]);
const linearRingSchema = z
  .array(coordinateSchema)
  .min(4)
  .superRefine((positions, context) => {
    const first = positions[0];
    const last = positions[positions.length - 1];
    if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
      context.addIssue({ code: 'custom', message: 'Polygon rings must be closed.' });
    }
  });
const geometrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: coordinateSchema }),
  z.object({ type: z.literal('LineString'), coordinates: z.array(coordinateSchema).min(2) }),
  z.object({
    type: z.literal('Polygon'),
    coordinates: z.array(linearRingSchema).min(1),
  }),
]);

export const siteCollectionSchema = z.object({
  type: z.literal('FeatureCollection'),
  id: z.string(),
  properties: z.object({
    name: z.string(),
    center: z.object({ lat: z.number(), lng: z.number() }),
  }),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  features: z.array(
    z.object({
      type: z.literal('Feature'),
      properties: z.object({
        label: z.string(),
        category: z.string(),
        labelPosition: coordinateSchema.optional(),
        labelOffset: z.tuple([z.number(), z.number()]).optional(),
      }),
      geometry: geometrySchema,
    }),
  ),
});

export type SiteCollection = z.infer<typeof siteCollectionSchema>;

const siteFiles = ['chemical-site.geojson', 'park.geojson', 'industrial-estate.geojson'] as const;

const sites = new Map(
  siteFiles.map((filename) => {
    const file = fileURLToPath(new URL(`../seed/sites/${filename}`, import.meta.url));
    const site = siteCollectionSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    return [site.id, site] as const;
  }),
);

export function listSites() {
  return [...sites.values()].map(({ id, properties }) => ({
    id,
    name: properties.name,
    center: properties.center,
  }));
}

export function getSite(siteId: string): SiteCollection | undefined {
  return sites.get(siteId);
}
