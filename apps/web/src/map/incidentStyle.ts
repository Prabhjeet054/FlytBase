import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ExpressionSpecification, StyleSpecification } from 'maplibre-gl';
import { addHazardIcons } from './hazardIcons';
import { addMapImages } from './mapImages';
import type { MapLayerId } from './layerPrefs';
import { SATELLITE_ATTRIBUTION, type MapConfig } from './mapConfig';

export const SITE_LABEL_TEXT_SIZE = ['interpolate', ['linear'], ['zoom'], 16, 14, 19, 18] as const;

export const LAYER_GROUPS: Record<MapLayerId, readonly string[]> = {
  site: ['site-fill', 'site-line', 'site-roads', 'site-labels', 'site-icons', 'site-icon-labels'],
  people: [
    'live-camera-ring',
    'live-camera-cone',
    'people-accuracy-fill',
    'people-accuracy-line',
    'people-heading',
    'people-circles',
    'people-codes',
    'people-slash',
    'people-labels',
    'people-cluster-circles',
    'people-cluster-warning',
    'people-cluster-labels',
  ],
  // Person trails are filtered as data (global toggle or per-person "Show trail").
  personTrails: [],
  previousBoundaries: ['previous-zone-line', 'previous-zone-labels'],
  drones: [],
  cameras: ['camera-fill', 'camera-line'],
  zones: [
    'zone-fill',
    'zone-line',
    'zone-labels',
    'knowledge-critical-line',
    'knowledge-critical-pin',
    'plume-fill',
    'wind-arrow',
    'wind-label',
    'coverage-cells',
    'sector-unvisited',
    'sector-overlap-fill',
    'sector-overlap-line',
  ],
  pins: ['pin-circles', 'pin-glyphs', 'pin-labels'],
  media: ['media-circles', 'media-cameras'],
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

export function addIncidentLayers(map: MapLibreMap, config: MapConfig): void {
  if (map.getLayer('incident-point')) return;
  const sources = [
    'site-structures',
    'site-roads',
    'site-labels',
    'site-icons',
    'incident',
    'incident-area',
    'people',
    'people-accuracy',
    'people-clusters',
    'people-trails',
    'live-cameras',
    'cameras',
    'trails',
    'previous-zones',
    'previous-zone-labels',
    'plume',
    'wind',
    'coverage',
    'sector-unvisited',
    'sector-overlap',
    'zones',
    'zone-labels',
    'pins',
    'media',
  ];
  for (const id of sources) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  }
  addHazardIcons(map);
  addMapImages(map);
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
    id: 'plume-fill',
    type: 'fill',
    source: 'plume',
    paint: { 'fill-color': '#94a3b8', 'fill-opacity': 0.22, 'fill-outline-color': '#64748b' },
  });
  map.addLayer({
    id: 'previous-zone-line',
    type: 'line',
    source: 'previous-zones',
    layout: { visibility: 'none' },
    paint: { 'line-color': '#94a3b8', 'line-width': 2, 'line-dasharray': [2, 2] },
  });
  map.addLayer({
    id: 'previous-zone-labels',
    type: 'symbol',
    source: 'previous-zone-labels',
    layout: {
      visibility: 'none',
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 12,
    },
    paint: { ...halo, 'text-color': '#cbd5e1' },
  });
  map.addLayer({
    id: 'zone-fill',
    type: 'fill',
    source: 'zones',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: {
      'fill-color': ['coalesce', ['get', 'color'], '#38bdf8'],
      'fill-opacity': ['case', ['==', ['get', 'category'], 'no_go'], 0.28, 0.16],
    },
  });
  map.addLayer({
    id: 'zone-line',
    type: 'line',
    source: 'zones',
    paint: {
      'line-color': ['coalesce', ['get', 'color'], '#38bdf8'],
      'line-width': ['case', ['==', ['get', 'category'], 'no_go'], 4, 2.5],
    },
  });
  // Critical site knowledge stands out for everyone, the drone operator included.
  map.addLayer({
    id: 'knowledge-critical-line',
    type: 'line',
    source: 'zones',
    filter: ['==', ['get', 'critical'], 1],
    paint: { 'line-color': '#ef4444', 'line-width': 5, 'line-dasharray': [2, 1] },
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
    id: 'people-trail-lines',
    type: 'line',
    source: 'people-trails',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['coalesce', ['get', 'color'], '#e2e8f0'],
      'line-width': 2.5,
      'line-opacity': 0.6,
      'line-dasharray': [1, 1.5],
    },
  });
  const opacityByFreshness: ExpressionSpecification = [
    'match',
    ['get', 'freshness'],
    'live',
    1,
    'delayed',
    0.85,
    'stale',
    0.45,
    'disconnected',
    0.55,
    1,
  ];
  map.addLayer({
    id: 'people-accuracy-fill',
    type: 'fill',
    source: 'people-accuracy',
    paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 },
  });
  map.addLayer({
    id: 'people-accuracy-line',
    type: 'line',
    source: 'people-accuracy',
    paint: { 'line-color': ['get', 'color'], 'line-width': 1, 'line-opacity': 0.6 },
  });
  map.addLayer({
    id: 'people-heading',
    type: 'symbol',
    source: 'people',
    filter: ['>=', ['get', 'heading'], 0],
    layout: {
      'icon-image': 'person-heading',
      'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'icon-opacity': opacityByFreshness },
  });
  map.addLayer({
    id: 'people-circles',
    type: 'circle',
    source: 'people',
    paint: {
      'circle-radius': 11,
      'circle-color': ['coalesce', ['get', 'color'], '#94a3b8'],
      'circle-opacity': ['case', ['==', ['get', 'manual'], 1], 0.5, opacityByFreshness],
      'circle-stroke-width': ['case', ['==', ['get', 'manual'], 1], 3, 2],
      'circle-stroke-color': ['case', ['==', ['get', 'manual'], 1], '#f8fafc', '#0b1220'],
      'circle-stroke-opacity': opacityByFreshness,
    },
  });
  map.addLayer({
    id: 'people-codes',
    type: 'symbol',
    source: 'people',
    layout: {
      'text-field': ['get', 'code'],
      'text-font': font,
      'text-size': 10,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#0b1220', 'text-opacity': opacityByFreshness },
  });
  map.addLayer({
    id: 'people-slash',
    type: 'symbol',
    source: 'people',
    filter: ['==', ['get', 'freshness'], 'disconnected'],
    layout: {
      'icon-image': 'person-slash',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
  map.addLayer({
    id: 'people-labels',
    type: 'symbol',
    source: 'people',
    layout: {
      'text-field': [
        'case',
        ['==', ['get', 'tag'], ''],
        ['get', 'label'],
        ['concat', ['get', 'label'], '\n', ['get', 'tag']],
      ],
      'text-font': font,
      'text-size': 13,
      'text-offset': [0, 1.3],
      'text-anchor': 'top',
    },
    paint: {
      ...halo,
      'text-color': [
        'match',
        ['get', 'freshness'],
        'stale',
        '#fdba74',
        'disconnected',
        '#cbd5e1',
        '#f8fafc',
      ],
    },
  });
  map.addLayer({
    id: 'people-cluster-circles',
    type: 'circle',
    source: 'people-clusters',
    paint: {
      'circle-radius': 20,
      'circle-color': '#1e293b',
      'circle-stroke-color': '#f8fafc',
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'people-cluster-warning',
    type: 'circle',
    source: 'people-clusters',
    filter: ['==', ['get', 'warning'], 1],
    paint: {
      'circle-radius': 6,
      'circle-color': '#f97316',
      'circle-stroke-color': '#0b1220',
      'circle-stroke-width': 2,
      'circle-translate': [15, -15],
    },
  });
  map.addLayer({
    id: 'people-cluster-labels',
    type: 'symbol',
    source: 'people-clusters',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 12,
      'text-allow-overlap': true,
    },
    paint: { 'text-color': '#f8fafc' },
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
    id: 'zone-labels',
    type: 'symbol',
    source: 'zone-labels',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 13,
      'text-allow-overlap': false,
    },
    paint: halo,
  });
  map.addLayer({
    id: 'coverage-cells',
    type: 'circle',
    source: 'coverage',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 1.5, 19, 6],
      'circle-color': '#22c55e',
      'circle-opacity': 0.35,
    },
  });
  map.addLayer({
    id: 'sector-unvisited',
    type: 'line',
    source: 'sector-unvisited',
    paint: { 'line-color': '#fbbf24', 'line-width': 4, 'line-dasharray': [1, 1] },
  });
  map.addLayer({
    id: 'sector-overlap-fill',
    type: 'fill',
    source: 'sector-overlap',
    paint: { 'fill-color': '#ef4444', 'fill-opacity': 0.55 },
  });
  map.addLayer({
    id: 'sector-overlap-line',
    type: 'line',
    source: 'sector-overlap',
    paint: { 'line-color': '#fecaca', 'line-width': 2 },
  });
  map.addLayer({
    id: 'wind-arrow',
    type: 'symbol',
    source: 'wind',
    layout: {
      'icon-image': 'arrow-head',
      'icon-size': 1.1,
      'icon-rotate': ['get', 'downwindDeg'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
    },
  });
  map.addLayer({
    id: 'wind-label',
    type: 'symbol',
    source: 'wind',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': font,
      'text-size': 12,
      'text-offset': [0, 2.2],
      'text-allow-overlap': true,
    },
    paint: halo,
  });
  map.addLayer({
    id: 'pin-circles',
    type: 'circle',
    source: 'pins',
    paint: {
      'circle-radius': [
        'case',
        ['==', ['get', 'category'], 'staging'],
        17,
        ['has', 'category'],
        11,
        6,
      ],
      'circle-color': ['coalesce', ['get', 'color'], '#f59e0b'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#0b1220',
    },
  });
  map.addLayer({
    id: 'pin-glyphs',
    type: 'symbol',
    source: 'pins',
    filter: ['has', 'category'],
    layout: {
      'text-field': ['coalesce', ['get', 'glyph'], ''],
      'text-font': font,
      'text-size': ['case', ['==', ['get', 'category'], 'staging'], 22, 12],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': '#0b1220' },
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
      'circle-radius': ['case', ['==', ['get', 'important'], 1], 9, 6],
      'circle-color': ['case', ['==', ['get', 'important'], 1], '#ef4444', '#a78bfa'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#0b1220',
    },
  });
  // Field photos: a camera cone pointing the way the camera faced.
  map.addLayer({
    id: 'media-cameras',
    type: 'symbol',
    source: 'media',
    filter: ['==', ['get', 'hasHeading'], 1],
    layout: {
      'icon-image': 'camera-cone',
      'icon-size': 0.7,
      'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
  // People sharing their phone camera live: a red ring and a cone their way.
  map.addLayer({
    id: 'knowledge-critical-pin',
    type: 'circle',
    source: 'pins',
    filter: ['==', ['get', 'critical'], 1],
    paint: {
      'circle-radius': 18,
      'circle-color': 'rgba(239, 68, 68, 0.15)',
      'circle-stroke-width': 3,
      'circle-stroke-color': '#ef4444',
    },
  });
  map.addLayer({
    id: 'live-camera-ring',
    type: 'circle',
    source: 'live-cameras',
    paint: {
      'circle-radius': 16,
      'circle-color': 'rgba(239, 68, 68, 0.18)',
      'circle-stroke-width': 3,
      'circle-stroke-color': '#ef4444',
    },
  });
  map.addLayer({
    id: 'live-camera-cone',
    type: 'symbol',
    source: 'live-cameras',
    layout: {
      'icon-image': 'camera-cone',
      'icon-size': 0.8,
      'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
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
