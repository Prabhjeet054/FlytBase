import type { StyleSpecification } from 'maplibre-gl';
import { addHazardIcons } from './hazardIcons';
import type { MapLayerId } from './layerPrefs';
import { SATELLITE_ATTRIBUTION, type MapConfig } from './mapConfig';

export const SITE_LABEL_TEXT_SIZE = ['interpolate', ['linear'], ['zoom'], 16, 14, 19, 18] as const;

export const LAYER_GROUPS: Record<MapLayerId, readonly string[]> = {
  site: ['site-fill', 'site-line', 'site-roads', 'site-labels', 'site-icons', 'site-icon-labels'],
  people: ['people-circles', 'people-labels'],
  drones: [],
  cameras: ['camera-fill', 'camera-line'],
  zones: ['zone-fill', 'zone-line'],
  pins: ['pin-circles', 'pin-labels'],
  media: ['media-circles'],
  trails: ['trail-lines'],
};

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

export function satelliteStyle(config: MapConfig): StyleSpecification {
  return {
    version: 8,
    glyphs: config.glyphs.replace(/^https:\/\//, 'lir://'),
    sources: {
      satellite: {
        type: 'raster',
        tiles: [config.satelliteTiles.replace(/^https:\/\//, 'lir://')],
        tileSize: 256,
        attribution: SATELLITE_ATTRIBUTION,
      },
    },
    layers: [{ id: 'satellite-base', type: 'raster', source: 'satellite' }],
  } as StyleSpecification;
}

export function addIncidentLayers(map: import('maplibre-gl').Map, config: MapConfig): void {
  if (map.getLayer('incident-point')) return;
  const sources = [
    'site-structures',
    'site-roads',
    'site-labels',
    'site-icons',
    'incident',
    'incident-area',
    'people',
    'cameras',
    'trails',
    'zones',
    'pins',
    'media',
  ];
  for (const id of sources) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  }
  addHazardIcons(map);
  const font = [config.labelFont];
  const halo = { 'text-halo-color': '#0b1220', 'text-halo-width': 2, 'text-color': '#f8fafc' };
  map.addLayer({
    id: 'incident-area-fill',
    type: 'fill',
    source: 'incident-area',
    paint: { 'fill-color': '#f43f5e', 'fill-opacity': 0.12 },
  });
  map.addLayer({
    id: 'incident-area-line',
    type: 'line',
    source: 'incident-area',
    paint: { 'line-color': '#fb7185', 'line-width': 2, 'line-dasharray': [2, 1.5] },
  });
  map.addLayer({
    id: 'site-fill',
    type: 'fill',
    source: 'site-structures',
    paint: {
      'fill-color': [
        'match',
        ['get', 'category'],
        'tank',
        '#f59e0b',
        'solvent',
        '#c084fc',
        '#94a3b8',
      ],
      'fill-opacity': 0.38,
    },
  });
  map.addLayer({
    id: 'site-line',
    type: 'line',
    source: 'site-structures',
    paint: { 'line-color': '#e2e8f0', 'line-width': 1.5 },
  });
  map.addLayer({
    id: 'site-roads',
    type: 'line',
    source: 'site-roads',
    paint: { 'line-color': '#cbd5e1', 'line-width': 4 },
  });
  map.addLayer({
    id: 'zone-fill',
    type: 'fill',
    source: 'zones',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': ['coalesce', ['get', 'color'], '#38bdf8'], 'fill-opacity': 0.18 },
  });
  map.addLayer({
    id: 'zone-line',
    type: 'line',
    source: 'zones',
    paint: { 'line-color': ['coalesce', ['get', 'color'], '#38bdf8'], 'line-width': 2 },
  });
  map.addLayer({
    id: 'camera-fill',
    type: 'fill',
    source: 'cameras',
    paint: {
      'fill-color': [
        'case',
        [
          'in',
          ['coalesce', ['feature-state', 'freshness'], 'live'],
          ['literal', ['stale', 'disconnected']],
        ],
        '#94a3b8',
        ['coalesce', ['get', 'color'], '#38bdf8'],
      ],
      'fill-opacity': [
        'case',
        [
          'in',
          ['coalesce', ['feature-state', 'freshness'], 'live'],
          ['literal', ['stale', 'disconnected']],
        ],
        0.12,
        0.28,
      ],
    },
  });
  map.addLayer({
    id: 'camera-line',
    type: 'line',
    source: 'cameras',
    paint: {
      'line-color': [
        'case',
        [
          'in',
          ['coalesce', ['feature-state', 'freshness'], 'live'],
          ['literal', ['stale', 'disconnected']],
        ],
        '#94a3b8',
        ['coalesce', ['get', 'color'], '#38bdf8'],
      ],
      'line-width': 1.5,
    },
  });
  map.addLayer({
    id: 'trail-lines',
    type: 'line',
    source: 'trails',
    paint: {
      'line-color': ['coalesce', ['get', 'color'], '#38bdf8'],
      'line-width': 3,
      'line-opacity': 0.75,
    },
  });
  map.addLayer({
    id: 'people-circles',
    type: 'circle',
    source: 'people',
    paint: {
      'circle-radius': 7,
      'circle-color': [
        'match',
        ['coalesce', ['feature-state', 'freshness'], 'live'],
        'live',
        '#22c55e',
        'delayed',
        '#eab308',
        'stale',
        '#f97316',
        'disconnected',
        '#94a3b8',
        '#22c55e',
      ],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#0b1220',
    },
  });
  map.addLayer({
    id: 'people-labels',
    type: 'symbol',
    source: 'people',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 14,
      'text-offset': [0, 1.1],
      'text-anchor': 'top',
    },
    paint: halo,
  });
  map.addLayer({
    id: 'site-labels',
    type: 'symbol',
    source: 'site-labels',
    minzoom: 16,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': SITE_LABEL_TEXT_SIZE as unknown as number,
      'text-anchor': 'center',
    },
    paint: halo,
  });
  map.addLayer({
    id: 'site-icons',
    type: 'symbol',
    source: 'site-icons',
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-size': 1,
      'icon-allow-overlap': true,
    },
  });
  map.addLayer({
    id: 'site-icon-labels',
    type: 'symbol',
    source: 'site-icons',
    minzoom: 16,
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 14,
      'text-offset': [0, 1.3],
      'text-anchor': 'top',
    },
    paint: halo,
  });
  map.addLayer({
    id: 'pin-circles',
    type: 'circle',
    source: 'pins',
    paint: {
      'circle-radius': 6,
      'circle-color': '#f59e0b',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#0b1220',
    },
  });
  map.addLayer({
    id: 'pin-labels',
    type: 'symbol',
    source: 'pins',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 14,
      'text-offset': [0, 1],
      'text-anchor': 'top',
    },
    paint: halo,
  });
  map.addLayer({
    id: 'media-circles',
    type: 'circle',
    source: 'media',
    paint: {
      'circle-radius': 6,
      'circle-color': '#a78bfa',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#0b1220',
    },
  });
  map.addLayer({
    id: 'incident-point',
    type: 'circle',
    source: 'incident',
    paint: {
      'circle-radius': 8,
      'circle-color': '#f43f5e',
      'circle-stroke-width': 3,
      'circle-stroke-color': '#fff',
    },
  });
  map.addLayer({
    id: 'incident-label',
    type: 'symbol',
    source: 'incident',
    layout: {
      'text-field': 'INCIDENT',
      'text-font': font,
      'text-size': 14,
      'text-offset': [0, -1.4],
      'text-anchor': 'bottom',
    },
    paint: halo,
  });
}
