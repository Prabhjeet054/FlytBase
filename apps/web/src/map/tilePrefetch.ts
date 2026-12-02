import type { LatLng } from '@lir/shared';
import { MAP_TILE_BUDGET_BYTES, MAP_TILE_CACHE, type MapConfig } from './mapConfig';

const METERS_PER_DEG_LAT = 111_320;

export interface PrefetchNetwork {
  quality?: 'good' | 'poor' | 'bad' | 'very_bad' | 'offline';
  effectiveType?: string;
  saveData?: boolean;
}

export function shouldPrefetchTiles(network: PrefetchNetwork): boolean {
  if (network.saveData) return false;
  if (network.quality && network.quality !== 'good') return false;
  const kind = network.effectiveType?.toLowerCase();
  if (kind === 'slow-2g' || kind === '2g' || kind === '3g') return false;
  return network.quality === 'good' || kind === '4g' || kind === undefined;
}

export function tileRange(
  west: number,
  south: number,
  east: number,
  north: number,
  zoom: number,
): Array<{ z: number; x: number; y: number }> {
  const tiles: Array<{ z: number; x: number; y: number }> = [];
  const x0 = lonToTile(west, zoom);
  const x1 = lonToTile(east, zoom);
  const y0 = latToTile(north, zoom);
  const y1 = latToTile(south, zoom);
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) tiles.push({ z: zoom, x, y });
  }
  return tiles;
}

export function tilesForBox(
  center: LatLng,
  sideM: number,
  zooms: readonly number[],
  template: string,
): string[] {
  const half = sideM / 2;
  const dLat = half / METERS_PER_DEG_LAT;
  const dLng = half / (METERS_PER_DEG_LAT * Math.cos((center.lat * Math.PI) / 180));
  const urls: string[] = [];
  for (const zoom of zooms) {
    for (const tile of tileRange(
      center.lng - dLng,
      center.lat - dLat,
      center.lng + dLng,
      center.lat + dLat,
      zoom,
    )) {
      urls.push(fillTileTemplate(template, tile.z, tile.x, tile.y));
    }
  }
  return urls;
}

export function incidentTileUrls(
  center: LatLng,
  config: MapConfig,
  streetsTiles = config.streetsTiles,
): string[] {
  const zooms = [16, 17, 18, 15, 14];
  return [
    config.streetsStyle,
    glyphUrl(config.glyphs, config.labelFont, '0-255'),
    glyphUrl(config.glyphs, 'Noto Sans Bold', '0-255'),
    ...tilesForBox(center, 2_000, zooms, streetsTiles),
    ...tilesForBox(center, 2_000, zooms, config.satelliteTiles),
  ];
}

export async function prefetchMapTiles(input: {
  urls: readonly string[];
  budgetBytes?: number;
  fetchImpl?: typeof fetch;
  cacheName?: string;
  signal?: AbortSignal;
}): Promise<{ fetched: number; bytes: number; stopped: boolean }> {
  const budget = input.budgetBytes ?? MAP_TILE_BUDGET_BYTES;
  const fetchImpl = input.fetchImpl ?? fetch;
  let bytes = 0;
  let fetched = 0;
  let stopped = false;
  for (const url of input.urls) {
    if (input.signal?.aborted || bytes >= budget) {
      stopped = true;
      break;
    }
    try {
      const timeout = AbortSignal.timeout(12_000);
      const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
      const response = await fetchImpl(url, { signal });
      if (!response.ok) continue;
      const buffer = await response.arrayBuffer();
      if (bytes > 0 && bytes + buffer.byteLength > budget) {
        stopped = true;
        break;
      }
      if (buffer.byteLength === 0) continue;
      bytes += buffer.byteLength;
      fetched += 1;
      await storeTile(
        input.cacheName ?? MAP_TILE_CACHE,
        url,
        buffer,
        response.headers.get('content-type'),
      );
    } catch {
      if (input.signal?.aborted) {
        stopped = true;
        break;
      }
    }
  }
  return { fetched, bytes, stopped };
}

function glyphUrl(template: string, font: string, range: string): string {
  return template.replace('{fontstack}', encodeURIComponent(font)).replace('{range}', range);
}

function fillTileTemplate(template: string, z: number, x: number, y: number): string {
  return template
    .replaceAll('{z}', String(z))
    .replaceAll('{x}', String(x))
    .replaceAll('{y}', String(y));
}

function lonToTile(lng: number, zoom: number): number {
  return Math.floor(((lng + 180) / 360) * 2 ** zoom);
}

function latToTile(lat: number, zoom: number): number {
  const radians = (lat * Math.PI) / 180;
  const mercator = Math.log(Math.tan(radians) + 1 / Math.cos(radians));
  return Math.floor(((1 - mercator / Math.PI) / 2) * 2 ** zoom);
}

async function storeTile(
  cacheName: string,
  url: string,
  buffer: ArrayBuffer,
  contentType: string | null,
): Promise<void> {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(cacheName);
  await cache.put(
    url,
    new Response(buffer, {
      headers: { 'content-type': contentType ?? 'application/octet-stream' },
    }),
  );
}
