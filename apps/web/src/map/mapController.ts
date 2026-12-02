import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {
  GeolocateControl,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from 'maplibre-gl';
import {
  applyFeatureDiff,
  diffFeatures,
  toGeoFeature,
  type MapDiffTarget,
  type MapFeature,
} from './featureDiff';
import { addIncidentLayers, LAYER_GROUPS, satelliteStyle } from './incidentStyle';
import type { MapLayerId, MapPrefs } from './layerPrefs';
import { type MapConfig } from './mapConfig';
import { installTileCacheProtocol } from './tileProtocol';
import { cacheTileUrl } from './tileUrl';

setWorkerUrl(mapWorkerUrl);
installTileCacheProtocol();

export interface MapController {
  sync(sourceId: string, features: readonly MapFeature[]): void;
  setBase(base: MapPrefs['base']): void;
  setLayers(layers: MapPrefs['layers']): void;
  resize(): void;
  project(lng: number, lat: number): { x: number; y: number };
  unproject(x: number, y: number): { lng: number; lat: number };
  easeTo(lng: number, lat: number): void;
  recentre(lng: number, lat: number): void;
  setBearing(bearing: number): void;
  fitBounds(bbox: [number, number, number, number]): void;
  placeMarker(id: string, lng: number, lat: number, element: HTMLElement): void;
  getZoom(): number;
  onZoom(listener: (zoom: number) => void): () => void;
  flyTo(lng: number, lat: number, zoom?: number): void;
  /** Rendered features from the given layers at a canvas pixel (with a small tolerance). */
  queryAt(
    x: number,
    y: number,
    layers: readonly string[],
  ): Array<{ layer: string; properties: Record<string, unknown> }>;
  dropMarkers(keep: ReadonlySet<string>): void;
  /** The MapLibre map, for drawing tools that need it directly. */
  rawMap(): MapLibreMap;
  destroy(): void;
}

export function mountMap(
  container: HTMLElement,
  config: MapConfig,
  center: { lng: number; lat: number },
  style: StyleSpecification | string,
  streets: StyleSpecification | string,
  initialBase: MapPrefs['base'],
): MapController {
  const map = new MapLibreMap({
    container,
    style,
    center: [center.lng, center.lat],
    zoom: 16,
    attributionControl: { compact: true },
    fadeDuration: 0,
    cooperativeGestures: false,
  });
  map.addControl(new NavigationControl({ showCompass: true, visualizePitch: false }), 'top-right');
  map.addControl(
    new GeolocateControl({
      positionOptions: { enableHighAccuracy: true },
      trackUserLocation: false,
    }),
    'top-right',
  );
  map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

  const snapshots = new globalThis.Map<string, readonly MapFeature[]>();
  const applied = new globalThis.Map<string, readonly MapFeature[]>();
  const markers = new globalThis.Map<string, Marker>();
  let ready = false;
  let currentBase: MapPrefs['base'] = initialBase;
  let layers: MapPrefs['layers'] | null = null;

  const install = () => {
    useConfiguredStreetTiles(map, config);
    addIncidentLayers(map, config);
    const container = map.getContainer() as HTMLElement & { map?: MapLibreMap };
    container.dataset.mapReady = 'true';
    container.map = map;
    applied.clear();
    if (layers) applyVisibility(map, layers);
    ready = true;
    for (const [sourceId, features] of snapshots) push(sourceId, features);
  };
  map.on('style.load', install);

  function push(sourceId: string, features: readonly MapFeature[]) {
    const source = map.getSource(sourceId) as GeoJSONSource | undefined;
    if (!source || source.type !== 'geojson') return;
    const previous = applied.get(sourceId) ?? [];
    if (previous.length === 0) {
      if (features.length > 0) {
        void source.setData({ type: 'FeatureCollection', features: features.map(toGeoFeature) });
        for (const feature of features) {
          if (!feature.freshness) continue;
          map.setFeatureState(
            { source: sourceId, id: feature.id },
            { freshness: feature.freshness },
          );
        }
      }
      applied.set(sourceId, features);
      return;
    }
    const diff = diffFeatures(previous, features);
    applyFeatureDiff(targetFor(map, source, sourceId), diff);
    applied.set(sourceId, features);
  }

  return {
    sync(sourceId, features) {
      snapshots.set(sourceId, features);
      if (ready) push(sourceId, features);
    },
    setBase(next) {
      if (next === currentBase) return;
      currentBase = next;
      ready = false;
      map.setStyle(next === 'satellite' ? satelliteStyle(config) : streets);
    },
    setLayers(next) {
      layers = next;
      if (ready) applyVisibility(map, next);
    },
    resize: () => {
      const container = map.getContainer();
      container.style.width = '100%';
      container.style.height = '100%';
      map.resize();
    },
    project(lng, lat) {
      const point = map.project([lng, lat]);
      return { x: point.x, y: point.y };
    },
    unproject(x, y) {
      const lngLat = map.unproject([x, y]);
      return { lng: lngLat.lng, lat: lngLat.lat };
    },
    easeTo(lng, lat) {
      map.easeTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 17), duration: 600 });
    },
    recentre(lng, lat) {
      map.easeTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom(), 16),
        bearing: 0,
        duration: 600,
      });
    },
    setBearing(bearing) {
      map.easeTo({ bearing, duration: 300 });
    },
    fitBounds(bbox) {
      map.fitBounds(
        [
          [bbox[0], bbox[1]],
          [bbox[2], bbox[3]],
        ],
        { padding: 36, maxZoom: 18, duration: 0 },
      );
      if (map.getZoom() < 16) map.setZoom(16);
    },
    getZoom() {
      return map.getZoom();
    },
    onZoom(listener) {
      const handler = () => listener(map.getZoom());
      map.on('zoomend', handler);
      return () => {
        map.off('zoomend', handler);
      };
    },
    flyTo(lng, lat, zoom) {
      map.easeTo({ center: [lng, lat], zoom: zoom ?? Math.max(map.getZoom(), 17), duration: 500 });
    },
    queryAt(x, y, layers) {
      const present = layers.filter((id) => map.getLayer(id));
      if (present.length === 0) return [];
      const pad = 8;
      return map
        .queryRenderedFeatures(
          [
            [x - pad, y - pad],
            [x + pad, y + pad],
          ],
          { layers: present },
        )
        .map((feature) => ({
          layer: feature.layer.id,
          properties: (feature.properties ?? {}) as Record<string, unknown>,
        }));
    },
    placeMarker(id, lng, lat, element) {
      const existing = markers.get(id);
      if (existing && existing.getElement() === element) {
        existing.setLngLat([lng, lat]);
        return;
      }
      existing?.remove();
      markers.set(id, new Marker({ element, anchor: 'center' }).setLngLat([lng, lat]).addTo(map));
    },
    dropMarkers(keep) {
      for (const [id, marker] of markers) {
        if (keep.has(id)) continue;
        marker.remove();
        markers.delete(id);
      }
    },
    rawMap() {
      return map;
    },
    destroy() {
      for (const marker of markers.values()) marker.remove();
      map.remove();
    },
  };
}

function useConfiguredStreetTiles(map: MapLibreMap, config: MapConfig): void {
  const sources = map.getStyle()?.sources;
  if (!sources) return;
  const target = cacheTileUrl(config.streetsTiles);
  for (const [id, source] of Object.entries(sources)) {
    if (source.type !== 'vector') continue;
    const vector = map.getSource(id) as
      { tiles?: string[]; setTiles?: (tiles: string[]) => void } | undefined;
    if (vector?.tiles?.length === 1 && vector.tiles[0] === target) continue;
    vector?.setTiles?.([target]);
  }
}

function applyVisibility(map: MapLibreMap, layers: MapPrefs['layers']): void {
  for (const [group, ids] of Object.entries(LAYER_GROUPS) as Array<
    [MapLayerId, readonly string[]]
  >) {
    const visibility = layers[group] ? 'visible' : 'none';
    for (const id of ids) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility);
    }
  }
}

function targetFor(map: MapLibreMap, source: GeoJSONSource, sourceId: string): MapDiffTarget {
  return {
    updateData(diff) {
      void source.updateData(diff as Parameters<GeoJSONSource['updateData']>[0]);
    },
    setFeatureState(id, state) {
      map.setFeatureState({ source: sourceId, id }, state);
    },
  };
}
