import { describe, expect, it } from 'vitest';
import {
  chunkCount,
  describePhotoPlace,
  nearestSiteFeature,
  sniffImageType,
  type SiteFeatureLike,
} from './photoContext.js';

const features: SiteFeatureLike[] = [
  {
    properties: { label: 'Building C', category: 'building' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-121.90024, 37.39993],
          [-121.9, 37.39993],
          [-121.9, 37.40013],
          [-121.90024, 37.40013],
          [-121.90024, 37.39993],
        ],
      ],
    },
  },
  {
    properties: { label: 'Access road', category: 'road' },
    geometry: { type: 'LineString', coordinates: [[-121.901, 37.39986], [-121.899, 37.39986]] },
  },
  { properties: { label: 'Hydrant 1', category: 'hydrant' }, geometry: { type: 'Point', coordinates: [-121.90035, 37.3996] } },
];

describe('photo context', () => {
  it('names the nearest structure, not the road', () => {
    const nearest = nearestSiteFeature(features, { lat: 37.39985, lng: -121.90015 });
    expect(nearest?.label).toBe('Building C');
    expect(nearest!.distanceM).toBeGreaterThan(5);
    expect(describePhotoPlace(nearest)).toMatch(/^\d+ m from Building C$/);
    expect(describePhotoPlace(nearestSiteFeature(features, { lat: 37.4, lng: -121.9001 }))).toBe('In Building C');
    expect(nearestSiteFeature(features, { lat: 37.41, lng: -121.9 })).toBeNull();
  });

  it('sniffs image types by magic bytes', () => {
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(chunkCount(64 * 1024 * 3 + 1)).toBe(4);
  });
});
