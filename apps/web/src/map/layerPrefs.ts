export const MAP_LAYER_IDS = [
  'site',
  'people',
  'drones',
  'cameras',
  'zones',
  'pins',
  'media',
  'trails',
  'personTrails',
  'previousBoundaries',
] as const;

export type MapLayerId = (typeof MAP_LAYER_IDS)[number];

export const MAP_LAYER_LABELS: Record<MapLayerId, string> = {
  site: 'Site',
  people: 'People',
  drones: 'Drones',
  cameras: 'Camera views',
  zones: 'Zones',
  pins: 'Pins',
  media: 'Media',
  trails: 'Drone trails',
  personTrails: 'People trails (5 min)',
  previousBoundaries: 'Show previous boundary',
};

export interface MapPrefs {
  base: 'streets' | 'satellite';
  layers: Record<MapLayerId, boolean>;
}

const STORAGE_KEY = 'lir.map-prefs';

export function defaultMapPrefs(): MapPrefs {
  return {
    base: 'streets',
    layers: {
      site: true,
      people: true,
      drones: true,
      cameras: true,
      zones: true,
      pins: true,
      media: true,
      trails: true,
      personTrails: true,
      previousBoundaries: false,
    },
  };
}

export function loadMapPrefs(storage: Pick<Storage, 'getItem'> | null): MapPrefs {
  const fallback = defaultMapPrefs();
  if (!storage) return fallback;
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<MapPrefs>;
    const layers = { ...fallback.layers };
    for (const id of MAP_LAYER_IDS) {
      const value = parsed.layers?.[id];
      if (typeof value === 'boolean') layers[id] = value;
    }
    return {
      base: parsed.base === 'satellite' ? 'satellite' : 'streets',
      layers,
    };
  } catch {
    return fallback;
  }
}

export function saveMapPrefs(storage: Pick<Storage, 'setItem'>, prefs: MapPrefs): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(prefs));
}
