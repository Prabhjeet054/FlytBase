import type { SiteFeatureCollection } from '../api';

export const MAP_WIDTH = 540;
export const MAP_HEIGHT = 440;

export function project(
  lng: number,
  lat: number,
  bounds: SiteFeatureCollection['bbox'],
): [number, number] {
  return [
    ((lng - bounds[0]) / (bounds[2] - bounds[0])) * MAP_WIDTH,
    ((bounds[3] - lat) / (bounds[3] - bounds[1])) * MAP_HEIGHT,
  ];
}

export function unproject(
  xRatio: number,
  yRatio: number,
  bounds: SiteFeatureCollection['bbox'],
): { lat: number; lng: number } {
  return {
    lat: bounds[3] - yRatio * (bounds[3] - bounds[1]),
    lng: bounds[0] + xRatio * (bounds[2] - bounds[0]),
  };
}
