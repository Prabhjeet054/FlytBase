import polygonClipping from 'polygon-clipping';
import { haversineMeters, pointInPolygon } from '../geo.js';
import type { LatLng } from '../schemas/primitives.js';
import type { AnnotationState } from '../state/types.js';
import { lineSide } from './geofence.js';

export const KNOWLEDGE_TYPES = [
  'hazardous_material',
  'shut_off',
  'access_route',
  'occupants',
  'structural_risk',
  'other',
] as const;
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number];

export const KNOWLEDGE_LABELS: Record<KnowledgeType, string> = {
  hazardous_material: 'Hazardous material',
  shut_off: 'Shut-off point',
  access_route: 'Access route',
  occupants: 'Occupants inside',
  structural_risk: 'Structural risk',
  other: 'Other',
};

/** On-scene people are warned within this distance of a critical item. */
export const KNOWLEDGE_WARN_RADIUS_M = 30;

/** Site-file feature categories that are hazards in their own right. */
export const SITE_HAZARD_CATEGORIES = new Set(['solvent', 'tank', 'chemical', 'fuel', 'gas']);

export function isCriticalKnowledge(annotation: AnnotationState): boolean {
  return (
    annotation.status === 'active' &&
    annotation.knowledgeType !== undefined &&
    annotation.severity === 'critical'
  );
}

/**
 * Metres from a point to an annotation's nearest edge: 0 inside an area. Edge,
 * not centre — a wall 20 m away matters even when the building is 200 m long.
 */
export function distanceToAnnotationM(annotation: AnnotationState, point: LatLng): number {
  const { geometry } = annotation;
  if (geometry.type === 'Point') {
    const centre = { lng: geometry.coordinates[0] ?? 0, lat: geometry.coordinates[1] ?? 0 };
    const radius = annotation.kind === 'circle' ? (annotation.style?.radiusM ?? 0) : 0;
    return Math.max(0, haversineMeters(point, centre) - radius);
  }
  if (geometry.type === 'LineString') return lineSide(geometry.coordinates, point).distanceM;
  const ring = geometry.coordinates[0] ?? [];
  if (pointInPolygon(point, geometry)) return 0;
  return lineSide(ring, point).distanceM;
}

function annotationRing(annotation: AnnotationState): [number, number][] | null {
  if (annotation.geometry.type !== 'Polygon') return null;
  return (annotation.geometry.coordinates[0] ?? []).map((position) => [position[0] ?? 0, position[1] ?? 0]);
}

/** Whether a knowledge item lies (at least partly) inside a sector. */
export function itemInSector(item: AnnotationState, sector: AnnotationState): boolean {
  const sectorRing = annotationRing(sector);
  if (!sectorRing) return false;
  const itemRing = annotationRing(item);
  if (itemRing) {
    return polygonClipping.intersection([sectorRing], [itemRing]).length > 0;
  }
  if (item.geometry.type === 'Point') {
    return pointInPolygon(
      { lng: item.geometry.coordinates[0] ?? 0, lat: item.geometry.coordinates[1] ?? 0 },
      { type: 'Polygon', coordinates: [sectorRing] },
    );
  }
  const line = item.geometry.coordinates as ReadonlyArray<readonly number[]>;
  return line.some((position) =>
    pointInPolygon(
      { lng: position[0] ?? 0, lat: position[1] ?? 0 },
      { type: 'Polygon', coordinates: [sectorRing] },
    ),
  );
}

export interface KnowledgeWarning {
  item: AnnotationState;
  reason: 'near' | 'sector';
  distanceM: number;
}

/**
 * Critical knowledge a person should be told about now: within 30 m of them,
 * or inside a search sector assigned to their team. Items they acknowledged
 * are left out.
 */
export function knowledgeWarnings(input: {
  annotations: Record<string, AnnotationState> | readonly AnnotationState[];
  position?: LatLng | null;
  team?: string | null;
  acknowledged?: ReadonlySet<string>;
  radiusM?: number;
}): KnowledgeWarning[] {
  const list = Array.isArray(input.annotations) ? input.annotations : Object.values(input.annotations);
  const radius = input.radiusM ?? KNOWLEDGE_WARN_RADIUS_M;
  const sectors = input.team
    ? list.filter(
        (annotation) =>
          annotation.category === 'search_sector' &&
          annotation.status === 'active' &&
          annotation.assignedTeam === input.team,
      )
    : [];
  const warnings: KnowledgeWarning[] = [];
  for (const item of list) {
    if (!isCriticalKnowledge(item) || input.acknowledged?.has(item.id)) continue;
    const distanceM = input.position ? distanceToAnnotationM(item, input.position) : Number.POSITIVE_INFINITY;
    if (distanceM <= radius) warnings.push({ item, reason: 'near', distanceM });
    else if (sectors.some((sector) => itemInSector(item, sector))) {
      warnings.push({ item, reason: 'sector', distanceM });
    }
  }
  return warnings.sort((left, right) => left.distanceM - right.distanceM);
}
