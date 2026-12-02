import {
  SECTOR_STATUS_LABELS,
  isCriticalKnowledge,
  sectorStatus,
  type AnnotationCategory,
  type AnnotationState,
} from '@lir/shared';
import type { MapFeature } from '../map/featureDiff';

export interface CategoryStyle {
  label: string;
  color: string;
  /** Short glyph drawn inside point markers. */
  glyph: string;
  hint: string;
}

export const CATEGORY_STYLES: Record<AnnotationCategory, CategoryStyle> = {
  hazard: { label: 'Hazard', color: '#f97316', glyph: '!', hint: 'Something dangerous here' },
  no_go: { label: 'No-go zone', color: '#ef4444', glyph: '⛔', hint: 'Nobody goes in or past' },
  staging: { label: 'Staging', color: '#22c55e', glyph: 'P', hint: 'Where crews and vehicles set up' },
  search_sector: { label: 'Search sector', color: '#3b82f6', glyph: 'S', hint: 'An area for one team' },
  structure: { label: 'Structure', color: '#facc15', glyph: 'T', hint: 'A building or tank as a whole' },
  person: { label: 'Person', color: '#ec4899', glyph: '☺', hint: 'Someone who needs help' },
  access_route: { label: 'Access route', color: '#22d3ee', glyph: '→', hint: 'The way in or out' },
  note: { label: 'Note', color: '#e2e8f0', glyph: 'i', hint: 'Anything worth knowing' },
  incident_area: { label: 'Incident area', color: '#f59e0b', glyph: 'I', hint: 'Where the incident is' },
};

export const CATEGORY_ORDER: readonly AnnotationCategory[] = [
  'hazard',
  'note',
  'person',
  'structure',
  'access_route',
  'staging',
  'no_go',
  'search_sector',
  'incident_area',
];

export const LABEL_SUGGESTIONS: Record<AnnotationCategory, readonly string[]> = {
  hazard: ['Gas leak', 'Fire spread', 'Structural damage', 'Chemical spill', 'Live wires'],
  no_go: ['No entry — collapse risk', 'No entry — toxic smoke', 'Nobody past this line'],
  staging: ['Ambulance staging', 'Fire engine staging', 'Equipment drop'],
  search_sector: ['Search sector'],
  structure: ['at risk of failure', 'about to fail', 'cleared', 'on fire'],
  person: ['Injured person', 'Person trapped', 'Missing person last seen'],
  access_route: ['Main access route', 'Emergency exit route', 'Route blocked'],
  note: ['Water supply here', 'Command post', 'Meeting point'],
  incident_area: ['Incident area'],
};

export type Severity = 'info' | 'caution' | 'critical';

export const SEVERITY_LABELS: Record<Severity, string> = {
  info: 'Info',
  caution: 'Caution',
  critical: 'Critical',
};

function displayLabel(annotation: AnnotationState): string {
  if (annotation.category === 'search_sector') {
    const status = SECTOR_STATUS_LABELS[sectorStatus(annotation)];
    return `${annotation.callsign ?? 'Sector'} · ${annotation.assignedTeam ?? 'Unassigned'} · ${status}`;
  }
  return annotation.callsign ? `${annotation.callsign} · ${annotation.label}` : annotation.label;
}

/** Search sectors take their team's colour; everything else its category colour. */
function annotationColor(annotation: AnnotationState): string {
  if (annotation.style?.color) return annotation.style.color;
  if (annotation.category === 'search_sector' && annotation.assignedTeam) {
    return teamColor(annotation.assignedTeam);
  }
  return CATEGORY_STYLES[annotation.category].color;
}

/** Stable colour per team name. */
export function teamColor(team: string): string {
  const palette = ['#3b82f6', '#a855f7', '#14b8a6', '#f59e0b', '#ec4899', '#84cc16', '#06b6d4', '#f97316'];
  let hash = 0;
  for (const char of team) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return palette[hash % palette.length]!;
}

function baseProperties(annotation: AnnotationState): Record<string, string | number> {
  return {
    annotationId: annotation.id,
    callsign: annotation.callsign ?? '',
    category: annotation.category,
    color: annotationColor(annotation),
    label: displayLabel(annotation),
    glyph: CATEGORY_STYLES[annotation.category].glyph,
    severity: annotation.severity ?? 'info',
    structureRef: annotation.structureRef ?? '',
    version: annotation.version,
    status: annotation.status,
    critical: isCriticalKnowledge(annotation) ? 1 : 0,
  };
}

export function circleRing(lng: number, lat: number, radiusM: number, steps = 48): [number, number][] {
  const ring: [number, number][] = [];
  const latScale = radiusM / 111_320;
  const lngScale = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let step = 0; step <= steps; step += 1) {
    const angle = (step / steps) * Math.PI * 2;
    ring.push([lng + Math.sin(angle) * lngScale, lat + Math.cos(angle) * latScale]);
  }
  return ring;
}

/** A label anchor inside an area: the vertex average (good enough for drawn zones). */
export function areaAnchor(ring: ReadonlyArray<readonly number[]>): [number, number] {
  const points = ring.length > 1 ? ring.slice(0, -1) : ring;
  const lng = points.reduce((sum, point) => sum + (point[0] ?? 0), 0) / Math.max(1, points.length);
  const lat = points.reduce((sum, point) => sum + (point[1] ?? 0), 0) / Math.max(1, points.length);
  return [lng, lat];
}

export function annotationRing(annotation: AnnotationState): [number, number][] | null {
  const geometry = annotation.geometry;
  if (annotation.kind === 'circle' && geometry.type === 'Point') {
    return circleRing(
      geometry.coordinates[0] ?? 0,
      geometry.coordinates[1] ?? 0,
      annotation.style?.radiusM ?? 40,
    );
  }
  if (geometry.type === 'Polygon') {
    return (geometry.coordinates[0] ?? []).map(
      (position) => [position[0] ?? 0, position[1] ?? 0] as [number, number],
    );
  }
  return null;
}

/** A representative point for cards, navigation and drone requests. */
export function annotationPoint(annotation: AnnotationState): { lat: number; lng: number } {
  const geometry = annotation.geometry;
  if (geometry.type === 'Point') {
    return { lng: geometry.coordinates[0] ?? 0, lat: geometry.coordinates[1] ?? 0 };
  }
  if (geometry.type === 'LineString') {
    const middle = geometry.coordinates[Math.floor(geometry.coordinates.length / 2)] ?? [0, 0];
    return { lng: middle[0] ?? 0, lat: middle[1] ?? 0 };
  }
  const [lng, lat] = areaAnchor(geometry.coordinates[0] ?? []);
  return { lng, lat };
}

export interface AnnotationLayers {
  areas: MapFeature[];
  lines: MapFeature[];
  points: MapFeature[];
  labels: MapFeature[];
}

export function annotationFeatures(annotations: readonly AnnotationState[]): AnnotationLayers {
  const layers: AnnotationLayers = { areas: [], lines: [], points: [], labels: [] };
  for (const annotation of annotations) {
    const properties = baseProperties(annotation);
    const ring = annotationRing(annotation);
    if (ring) {
      layers.areas.push({
        id: annotation.id,
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties,
      });
      const [lng, lat] =
        annotation.kind === 'circle' && annotation.geometry.type === 'Point'
          ? [annotation.geometry.coordinates[0] ?? 0, annotation.geometry.coordinates[1] ?? 0]
          : areaAnchor(ring);
      layers.labels.push({
        id: `label:${annotation.id}`,
        geometry: { type: 'Point', coordinates: [lng, lat] },
        properties,
      });
      continue;
    }
    const geometry = annotation.geometry;
    if (geometry.type === 'LineString') {
      layers.lines.push({
        id: annotation.id,
        geometry: {
          type: 'LineString',
          coordinates: geometry.coordinates.map((position) => [position[0] ?? 0, position[1] ?? 0]),
        },
        properties,
      });
      const { lng, lat } = annotationPoint(annotation);
      layers.labels.push({
        id: `label:${annotation.id}`,
        geometry: { type: 'Point', coordinates: [lng, lat] },
        properties,
      });
      continue;
    }
    if (geometry.type === 'Point') {
      layers.points.push({
        id: annotation.id,
        geometry: {
          type: 'Point',
          coordinates: [geometry.coordinates[0] ?? 0, geometry.coordinates[1] ?? 0],
        },
        properties,
      });
    }
  }
  return layers;
}

/** Find a site feature polygon by its label (site features are referenced by label). */
export function siteFeatureRing(
  features: ReadonlyArray<{ geometry: { type: string; coordinates: unknown }; properties: { label?: string } }>,
  label: string,
): [number, number][] | null {
  const feature = features.find(
    (item) => item.properties.label === label && item.geometry.type === 'Polygon',
  );
  if (!feature) return null;
  const rings = feature.geometry.coordinates as number[][][];
  const ring = rings[0];
  if (!ring) return null;
  return ring.map((position) => [position[0] ?? 0, position[1] ?? 0] as [number, number]);
}
