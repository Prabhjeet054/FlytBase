import { describe, expect, it, vi } from 'vitest';
import type { SiteFeature } from '../api';
import { MAP_CONTEXT_ACTIONS } from './contextActions';
import { applyFeatureDiff, diffFeatures, type MapFeature } from './featureDiff';
import { SITE_LABEL_TEXT_SIZE } from './incidentStyle';
import { loadMapPrefs, saveMapPrefs } from './layerPrefs';
import { readMapConfig } from './mapConfig';
import { rewriteStreetsStyle } from './streetsStyle';
import { cacheTileUrl, httpsTileUrl } from './tileUrl';
import { pinFromSearch } from './pinLink';
import { classifySite } from './siteLayers';
import { prefetchMapTiles, shouldPrefetchTiles, tilesForBox } from './tilePrefetch';

const tank: SiteFeature = {
  type: 'Feature',
  properties: { label: 'Tank 3', category: 'tank' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
  },
};

const building: SiteFeature = {
  type: 'Feature',
  properties: { label: 'Building C', category: 'building' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [2, 2],
        [3, 2],
        [3, 3],
        [2, 3],
        [2, 2],
      ],
    ],
  },
};

describe('incident map model', () => {
  it('reads tile URLs from config and rejects templates that are not https', () => {
    expect(readMapConfig({}).streetsStyle).toBe('https://tiles.openfreemap.org/styles/liberty');
    expect(
      readMapConfig({ VITE_MAP_STREETS_TILES: 'http://evil/{z}/{x}/{y}' }).streetsTiles,
    ).toContain('tiles.openfreemap.org');
    expect(
      readMapConfig({ VITE_MAP_SATELLITE_TILES: 'https://example.com/tile/{z}/{y}/{x}' })
        .satelliteTiles,
    ).toBe('https://example.com/tile/{z}/{y}/{x}');
  });

  it('remembers layer toggles on the device', () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    };
    const prefs = loadMapPrefs(storage);
    prefs.layers.trails = false;
    prefs.base = 'satellite';
    saveMapPrefs(storage, prefs);
    expect(loadMapPrefs(storage)).toMatchObject({
      base: 'satellite',
      layers: { trails: false, site: true },
    });
  });

  it('classifies buildings, tanks, hazards and access roads', () => {
    const site = classifySite([
      tank,
      building,
      {
        type: 'Feature',
        properties: { label: 'Hydrant 2', category: 'hydrant' },
        geometry: { type: 'Point', coordinates: [1, 1] },
      },
      {
        type: 'Feature',
        properties: { label: 'Access road west', category: 'road' },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [0, 1],
          ],
        },
      },
    ]);
    expect(site.labels.map((feature) => feature.properties.label)).toEqual(
      expect.arrayContaining(['Tank 3', 'Building C', 'Access road west']),
    );
    expect(site.icons.map((feature) => feature.properties.icon)).toContain('hazard-hydrant');
    expect(site.roads).toHaveLength(1);
    expect(site.structures).toHaveLength(2);
  });

  it('keeps site labels at least 14px from zoom 16 through 19', () => {
    const sizes = SITE_LABEL_TEXT_SIZE.filter((value) => typeof value === 'number');
    expect(sizes).toEqual([16, 14, 19, 18]);
    expect(Math.min(...sizes.filter((_, index) => index % 2 === 1))).toBeGreaterThanOrEqual(14);
  });

  it('updates moved features without replacing the source', () => {
    const prior = people(0);
    const moved = people(0.001);
    const diff = diffFeatures(prior, moved);
    expect(diff.add).toHaveLength(0);
    expect(diff.remove).toHaveLength(0);
    expect(diff.update).toHaveLength(50);
    const target = { updateData: vi.fn(), setFeatureState: vi.fn(), setData: vi.fn() };
    applyFeatureDiff(target, diff);
    expect(target.setData).not.toHaveBeenCalled();
    expect(target.updateData).toHaveBeenCalledTimes(1);

    const stale = prior.map((feature) => ({ ...feature, freshness: 'stale' }));
    const freshness = diffFeatures(prior, stale);
    expect(freshness.update).toHaveLength(0);
    expect(freshness.states).toHaveLength(50);
    target.updateData.mockClear();
    applyFeatureDiff(target, freshness);
    expect(target.updateData).not.toHaveBeenCalled();
    expect(target.setFeatureState).toHaveBeenCalledTimes(50);
  });

  it('prefetches a 2 km box only on a good network and stops at 25 MB', async () => {
    expect(shouldPrefetchTiles({ quality: 'good' })).toBe(true);
    expect(shouldPrefetchTiles({ quality: 'poor', effectiveType: '4g' })).toBe(false);
    expect(shouldPrefetchTiles({ quality: 'good', saveData: true })).toBe(false);
    expect(shouldPrefetchTiles({ effectiveType: '2g' })).toBe(false);

    const urls = tilesForBox(
      { lat: 37.4, lng: -121.9 },
      2_000,
      [14, 15, 16, 17, 18],
      'https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf',
    );
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls.length).toBeGreaterThan(10);
    expect(urls.length).toBeLessThan(500);
    expect(urls.some((url) => url.includes('/14/'))).toBe(true);
    expect(urls.some((url) => url.includes('/18/'))).toBe(true);

    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(20 * 1024 * 1024)));
    const result = await prefetchMapTiles({
      urls: ['https://tiles.example/a', 'https://tiles.example/b'],
      budgetBytes: 25 * 1024 * 1024,
      fetchImpl,
    });
    expect(result.fetched).toBe(1);
    expect(result.stopped).toBe(true);
    expect(result.bytes).toBe(20 * 1024 * 1024);
    expect(result.bytes).toBeLessThanOrEqual(25 * 1024 * 1024);
  });

  it('points street tiles at the cached tile template', () => {
    const config = readMapConfig({});
    const style = rewriteStreetsStyle(
      {
        version: 8,
        glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sprite: 'https://tiles.openfreemap.org/sprites/ofm',
        sources: {
          openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
          hillshade: {
            type: 'raster',
            tiles: ['https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png'],
            tileSize: 256,
          },
        },
        layers: [],
      },
      config,
    );
    const source = style.sources.openmaptiles;
    expect(source).toMatchObject({
      tiles: ['lir://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'],
    });
    expect('url' in source).toBe(false);
    expect(style.sources.hillshade).toBeUndefined();
    expect(style.glyphs).toBe('lir://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf');
    expect(style.sprite).toBe('https://tiles.openfreemap.org/sprites/ofm');
    expect(httpsTileUrl(cacheTileUrl(config.streetsTiles))).toBe(config.streetsTiles);
    const versioned = rewriteStreetsStyle(
      style,
      config,
      'https://tiles.openfreemap.org/backup_planet/version/{z}/{x}/{y}.pbf',
    );
    expect(versioned.sources.openmaptiles).toMatchObject({
      tiles: ['lir://tiles.openfreemap.org/backup_planet/version/{z}/{x}/{y}.pbf'],
    });
  });

  it('opens a shared pin from the link', () => {
    expect(pinFromSearch('?pin=37.39982,-121.90043')).toEqual({ lat: 37.39982, lng: -121.90043 });
    expect(pinFromSearch('?pin=nope')).toBeNull();
    expect(MAP_CONTEXT_ACTIONS.map((action) => action.label)).toEqual([
      'Mark this place',
      'I am here',
      'Ask drone to look here',
      'Share this point',
    ]);
  });
});

function people(shift: number): MapFeature[] {
  return Array.from({ length: 50 }, (_, index) => ({
    id: `person-${index}`,
    geometry: { type: 'Point', coordinates: [-121.9 + index / 10_000 + shift, 37.4] },
    properties: { label: `Person ${index}` },
    freshness: 'live',
  }));
}
