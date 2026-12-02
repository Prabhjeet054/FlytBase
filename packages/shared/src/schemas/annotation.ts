import { z } from 'zod';
import { geometrySchema } from './geometry.js';
import { timestampMsSchema, uuidSchema } from './primitives.js';

export const annotationKindSchema = z.enum(['point', 'line', 'polygon', 'circle']);

export const annotationCategorySchema = z.enum([
  'hazard',
  'no_go',
  'staging',
  'search_sector',
  'structure',
  'person',
  'access_route',
  'note',
  'incident_area',
]);

export const annotationStatusSchema = z.enum(['active', 'superseded', 'removed']);

export const annotationSeveritySchema = z.enum(['info', 'caution', 'critical']);

/** Short radio-friendly handle, e.g. "H-3" (hazard 3) or "Z-2" (no-go zone 2). */
export const annotationCallsignSchema = z.string().regex(/^[A-Z]-\d{1,4}$/);

export const annotationStyleSchema = z.object({
  color: z.string().min(1).optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  radiusM: z.number().positive().optional(),
});

const annotationObjectSchema = z.object({
  id: uuidSchema,
  incidentId: uuidSchema,
  kind: annotationKindSchema,
  category: annotationCategorySchema,
  label: z.string(),
  geometry: geometrySchema,
  style: annotationStyleSchema.optional(),
  assignedTeam: z.string().min(1).optional(),
  callsign: annotationCallsignSchema.optional(),
  severity: annotationSeveritySchema.optional(),
  /** Label of the site feature this annotation is about ("Tank 3"). */
  structureRef: z.string().min(1).max(80).optional(),
  /** For a no-go line: which side of its drawn direction nobody may cross to. */
  forbiddenSide: z.enum(['left', 'right']).optional(),
  /** Site knowledge (FR-4.3): what kind of thing staff are telling responders about. */
  knowledgeType: z
    .enum(['hazardous_material', 'shut_off', 'access_route', 'occupants', 'structural_risk', 'other'])
    .optional(),
  /** A short note in the author's words, shown in warnings. */
  note: z.string().trim().min(1).max(300).optional(),
  /** Search sector progress (FR §6.2 "Search here next"). */
  sectorStatus: z
    .enum(['unassigned', 'assigned', 'searching', 'cleared', 'needs_re_search'])
    .optional(),
  version: z.number().int().positive(),
  supersedesId: uuidSchema.optional(),
  status: annotationStatusSchema,
  createdBy: uuidSchema,
  createdAt: timestampMsSchema,
});

function annotationKindMatches(annotation: {
  kind: z.infer<typeof annotationKindSchema>;
  geometry: { type: string };
  style?: { radiusM?: number };
}): boolean {
  const geometryType = annotation.geometry.type;
  return (
    (annotation.kind === 'point' && geometryType === 'Point') ||
    (annotation.kind === 'line' && geometryType === 'LineString') ||
    (annotation.kind === 'polygon' && geometryType === 'Polygon') ||
    (annotation.kind === 'circle' &&
      geometryType === 'Point' &&
      annotation.style?.radiusM !== undefined)
  );
}

const kindMismatch = {
  code: 'custom' as const,
  message: 'Annotation geometry does not match its kind',
  path: ['geometry'],
};

export const annotationSchema = annotationObjectSchema.superRefine((annotation, ctx) => {
  if (!annotationKindMatches(annotation)) {
    ctx.addIssue(kindMismatch);
  }
});

/** Client submit shape: the server assigns id, incident, author, version, and status. */
export const annotationSubmitPayloadSchema = annotationObjectSchema
  .omit({
    id: true,
    incidentId: true,
    version: true,
    status: true,
    createdBy: true,
    createdAt: true,
  })
  .superRefine((annotation, ctx) => {
    if (!annotationKindMatches(annotation)) {
      ctx.addIssue(kindMismatch);
    }
  });

export type AnnotationKind = z.infer<typeof annotationKindSchema>;
export type AnnotationCategory = z.infer<typeof annotationCategorySchema>;
export type AnnotationStatus = z.infer<typeof annotationStatusSchema>;
export type AnnotationSeverity = z.infer<typeof annotationSeveritySchema>;
export type AnnotationStyle = z.infer<typeof annotationStyleSchema>;
export type Annotation = z.infer<typeof annotationSchema>;
