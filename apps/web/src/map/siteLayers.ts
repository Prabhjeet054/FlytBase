import type { SiteFeature } from '../api';
import type { MapFeature } from './featureDiff';

const STRUCTURES = new Set(['building', 'tank', 'warehouse']);
const HAZARDS = new Set(['hydrant', 'valve', 'solvent']);

export interface ClassifiedSite {
  structures: MapFeature[];
  roads: MapFeature[];
  labels: MapFeature[];
  icons: MapFeature[];
}

export function classifySite(features: readonly SiteFeature[]): ClassifiedSite {
  const layers: ClassifiedSite = { structures: [], roads: [], labels: [], icons: [] };
  features.forEach((feature, index) => {
    const category = feature.properties.category;
    const label = feature.properties.label;
    const id = `site:${category}:${label}:${index}`;
    if (
      feature.geometry.type === 'Polygon' &&
      (STRUCTURES.has(category) || category === 'solvent')
    ) {
      layers.structures.push({
        id,
        geometry: {
          type: 'Polygon',
          coordinates: feature.geometry.coordinates.map((ring) =>
            ring.map((position) => [position[0], position[1]]),
          ),
        },
        properties: { label, category },
      });
    }
    if (feature.geometry.type === 'LineString' && category === 'road') {
      layers.roads.push({
        id,
        geometry: {
          type: 'LineString',
          coordinates: feature.geometry.coordinates.map((position) => [position[0], position[1]]),
        },
        properties: { label },
      });
      layers.labels.push(pointFeature(`${id}:label`, labelPoint(feature), label, category));
    }
    if (feature.geometry.type === 'Polygon' && STRUCTURES.has(category)) {
      layers.labels.push(pointFeature(`${id}:label`, labelPoint(feature), label, category));
    }
    if (HAZARDS.has(category) || category === 'gate') {
      layers.icons.push({
        ...pointFeature(id, labelPoint(feature), label, category),
        properties: { label, category, icon: hazardIconName(category) },
      });
    }
  });
  return layers;
}

export function hazardIconName(category: string): string {
  if (category === 'hydrant') return 'hazard-hydrant';
  if (category === 'valve') return 'hazard-valve';
  if (category === 'solvent') return 'hazard-solvent';
  return 'hazard-gate';
}

function pointFeature(
  id: string,
  coordinates: [number, number],
  label: string,
  category: string,
): MapFeature {
  return {
    id,
    geometry: { type: 'Point', coordinates },
    properties: { label, category },
  };
}

function labelPoint(feature: SiteFeature): [number, number] {
  const placed = feature.properties.labelPosition;
  if (placed) return [placed[0], placed[1]];
  if (feature.geometry.type === 'Point') {
    return [feature.geometry.coordinates[0], feature.geometry.coordinates[1]];
  }
  if (feature.geometry.type === 'LineString') {
    const mid = feature.geometry.coordinates[Math.floor(feature.geometry.coordinates.length / 2)];
    return mid ? [mid[0], mid[1]] : [0, 0];
  }
  const ring = feature.geometry.coordinates[0] ?? [];
  const count = Math.max(1, ring.length - 1);
  let lng = 0;
  let lat = 0;
  for (let index = 0; index < count; index += 1) {
    lng += ring[index]?.[0] ?? 0;
    lat += ring[index]?.[1] ?? 0;
  }
  return [lng / count, lat / count];
}
