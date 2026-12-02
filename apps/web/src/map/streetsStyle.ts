import type { StyleSpecification, VectorSourceSpecification } from 'maplibre-gl';
import { MAP_TILE_CACHE, type MapConfig } from './mapConfig';
import { cacheTileUrl } from './tileUrl';

export function rewriteStreetsStyle(
  style: StyleSpecification,
  config: MapConfig,
  tiles = config.streetsTiles,
): StyleSpecification {
  const rasterIds = new Set<string>();
  for (const [id, source] of Object.entries(style.sources)) {
    if (source.type === 'vector') {
      const vector = source as VectorSourceSpecification;
      vector.tiles = [cacheTileUrl(tiles)];
      delete vector.url;
    }
    if (source.type === 'raster') rasterIds.add(id);
  }
  for (const id of rasterIds) delete style.sources[id];
  style.layers = style.layers.filter(
    (layer) => !('source' in layer) || !rasterIds.has(String(layer.source)),
  );
  if (typeof style.glyphs === 'string') style.glyphs = cacheTileUrl(style.glyphs);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) delete style.sprite;
  return style;
}

export interface LoadedStreetsStyle {
  style: StyleSpecification | string;
  tiles: string;
}

export async function loadStreetsStyle(config: MapConfig): Promise<LoadedStreetsStyle> {
  const text = await readStyleText(config.streetsStyle);
  if (!text) return { style: config.streetsStyle, tiles: config.streetsTiles };
  try {
    const parsed = JSON.parse(text) as StyleSpecification;
    const tiles = await streetTileTemplate(parsed, config);
    return { style: rewriteStreetsStyle(parsed, config, tiles), tiles };
  } catch {
    return { style: config.streetsStyle, tiles: config.streetsTiles };
  }
}

async function streetTileTemplate(style: StyleSpecification, config: MapConfig): Promise<string> {
  for (const source of Object.values(style.sources)) {
    if (source.type !== 'vector' || !('url' in source) || typeof source.url !== 'string') continue;
    const text = await readStyleText(source.url);
    if (!text) continue;
    const tiles = (JSON.parse(text) as { tiles?: string[] }).tiles?.[0];
    if (tiles?.includes('{z}')) return tiles;
  }
  return config.streetsTiles;
}

async function readStyleText(url: string): Promise<string | null> {
  if (typeof caches !== 'undefined') {
    const cache = await caches.open(MAP_TILE_CACHE);
    const hit = await cache.match(url, { ignoreVary: true });
    if (hit) return hit.text();
  }
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const text = await response.text();
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MAP_TILE_CACHE);
      await cache.put(url, new Response(text, { headers: { 'content-type': 'application/json' } }));
    }
    return text;
  } catch {
    return null;
  }
}
