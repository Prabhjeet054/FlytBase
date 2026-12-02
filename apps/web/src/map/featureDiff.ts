export type MapGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'LineString'; coordinates: [number, number][] }
  | { type: 'Polygon'; coordinates: [number, number][][] };

export interface MapFeature {
  id: string;
  geometry: MapGeometry;
  properties: Record<string, string | number>;
  freshness?: string;
}

export interface FeatureUpdate {
  id: string;
  newGeometry?: MapGeometry;
  addOrUpdateProperties?: Array<{ key: string; value: string | number }>;
}

export interface FeatureDiff {
  add: MapFeature[];
  update: FeatureUpdate[];
  remove: string[];
  states: Array<{ id: string; freshness: string }>;
}

export interface MapDiffTarget {
  updateData(diff: {
    add?: GeoFeature[];
    update?: FeatureUpdate[];
    remove?: string[];
    removeAll?: boolean;
  }): void;
  setFeatureState(id: string, state: { freshness: string }): void;
  setData?(data: unknown): void;
}

interface GeoFeature {
  type: 'Feature';
  id: string;
  geometry: MapGeometry;
  properties: Record<string, string | number>;
}

function geometryKey(geometry: MapGeometry): string {
  return JSON.stringify(geometry);
}

function propertyKey(properties: MapFeature['properties']): string {
  const keys = Object.keys(properties).sort();
  return keys.map((key) => `${key}:${properties[key]}`).join('|');
}

export function diffFeatures(
  previous: readonly MapFeature[],
  next: readonly MapFeature[],
): FeatureDiff {
  const prior = new Map(previous.map((feature) => [feature.id, feature]));
  const seen = new Set<string>();
  const diff: FeatureDiff = { add: [], update: [], remove: [], states: [] };
  for (const feature of next) {
    seen.add(feature.id);
    const before = prior.get(feature.id);
    if (!before) {
      diff.add.push(feature);
      if (feature.freshness) diff.states.push({ id: feature.id, freshness: feature.freshness });
      continue;
    }
    const geometryChanged = geometryKey(before.geometry) !== geometryKey(feature.geometry);
    const propertiesChanged = propertyKey(before.properties) !== propertyKey(feature.properties);
    if (geometryChanged || propertiesChanged) {
      const update: FeatureUpdate = { id: feature.id };
      if (geometryChanged) update.newGeometry = feature.geometry;
      if (propertiesChanged) {
        update.addOrUpdateProperties = Object.entries(feature.properties).map(([key, value]) => ({
          key,
          value,
        }));
      }
      diff.update.push(update);
    }
    if (feature.freshness && feature.freshness !== before.freshness) {
      diff.states.push({ id: feature.id, freshness: feature.freshness });
    }
  }
  for (const feature of previous) {
    if (!seen.has(feature.id)) diff.remove.push(feature.id);
  }
  return diff;
}

export function toGeoFeature(feature: MapFeature): GeoFeature {
  return {
    type: 'Feature',
    id: feature.id,
    geometry: feature.geometry,
    properties: feature.properties,
  };
}

/** Applies a diff with updateData and feature-state. Never replaces the source. */
export function applyFeatureDiff(target: MapDiffTarget, diff: FeatureDiff): boolean {
  const changed = diff.add.length > 0 || diff.update.length > 0 || diff.remove.length > 0;
  if (changed) {
    target.updateData({
      ...(diff.add.length > 0 ? { add: diff.add.map(toGeoFeature) } : {}),
      ...(diff.update.length > 0 ? { update: diff.update } : {}),
      ...(diff.remove.length > 0 ? { remove: diff.remove } : {}),
    });
  }
  for (const state of diff.states) target.setFeatureState(state.id, { freshness: state.freshness });
  return changed;
}
