export interface MapConfig {
  streetsStyle: string;
  streetsTiles: string;
  satelliteTiles: string;
  satelliteAttribution: string;
  glyphs: string;
  labelFont: string;
}

const STREETS_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const STREETS_TILES = 'https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf';
const SATELLITE_TILES =
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

export const SATELLITE_ATTRIBUTION =
  'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community';

export const MAP_TILE_CACHE = 'map-tiles';
export const MAP_TILE_BUDGET_BYTES = 25 * 1024 * 1024;

function httpsUrl(value: string | undefined, fallback: string): string {
  if (!value || !value.startsWith('https://')) return fallback;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return fallback;
    return value;
  } catch {
    return fallback;
  }
}

function tileTemplate(value: string | undefined, fallback: string): string {
  if (!value || !value.includes('{z}') || !value.includes('{x}') || !value.includes('{y}')) {
    return fallback;
  }
  const probe = value.replaceAll('{z}', '0').replaceAll('{x}', '0').replaceAll('{y}', '0');
  return httpsUrl(probe, '') ? value : fallback;
}

function glyphTemplate(value: string | undefined, fallback: string): string {
  if (!value || !value.includes('{fontstack}') || !value.includes('{range}')) return fallback;
  const probe = value.replace('{fontstack}', 'Noto%20Sans%20Regular').replace('{range}', '0-255');
  return httpsUrl(probe, '') ? value : fallback;
}

export function readMapConfig(env: Record<string, string | undefined>): MapConfig {
  return {
    streetsStyle: httpsUrl(env.VITE_MAP_STREETS_STYLE, STREETS_STYLE),
    streetsTiles: tileTemplate(env.VITE_MAP_STREETS_TILES, STREETS_TILES),
    satelliteTiles: tileTemplate(env.VITE_MAP_SATELLITE_TILES, SATELLITE_TILES),
    satelliteAttribution: SATELLITE_ATTRIBUTION,
    glyphs: glyphTemplate(env.VITE_MAP_GLYPHS, GLYPHS),
    labelFont: 'Noto Sans Regular',
  };
}

export const mapConfig = readMapConfig(import.meta.env);
