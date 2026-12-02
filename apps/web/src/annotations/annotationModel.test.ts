import type { AnnotationState } from '@lir/shared';
import { describe, expect, it, vi } from 'vitest';

vi.mock('terra-draw', () => ({}));
vi.mock('terra-draw-maplibre-gl-adapter', () => ({}));

const { annotationFeatures, annotationPoint, circleRing, siteFeatureRing } = await import(
  './annotationModel'
);
const { drawResultFromFeature } = await import('./terraDraw');

function annotation(overrides: Partial<AnnotationState>): AnnotationState {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    incidentId: '00000000-0000-4000-8000-0000000000aa',
    kind: 'point',
    category: 'hazard',
    label: 'Gas leak',
    geometry: { type: 'Point', coordinates: [-121.9, 37.4] },
    version: 1,
    status: 'active',
    createdBy: '00000000-0000-4000-8000-0000000000bb',
    createdAt: 1_800_000_000_000,
    ...overrides,
  } as AnnotationState;
}

describe('annotationFeatures', () => {
  it('labels points with their callsign and category colour', () => {
    const layers = annotationFeatures([annotation({ callsign: 'H-3' })]);
    expect(layers.points).toHaveLength(1);
    expect(layers.points[0]?.properties).toMatchObject({
      label: 'H-3 · Gas leak',
      category: 'hazard',
      color: '#f97316',
      annotationId: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('draws circles as areas with a centred label', () => {
    const layers = annotationFeatures([
      annotation({
        kind: 'circle',
        category: 'no_go',
        callsign: 'Z-1',
        style: { radiusM: 50 },
      }),
    ]);
    expect(layers.areas).toHaveLength(1);
    expect(layers.labels[0]?.geometry).toEqual({ type: 'Point', coordinates: [-121.9, 37.4] });
  });

  it('gives lines a midpoint anchor', () => {
    const line = annotation({
      kind: 'line',
      category: 'access_route',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
      },
    });
    expect(annotationPoint(line)).toEqual({ lng: 1, lat: 1 });
    expect(annotationFeatures([line]).lines).toHaveLength(1);
  });
});

describe('drawResultFromFeature', () => {
  it('turns a Terra Draw circle polygon into a centre and radius', () => {
    const ring = circleRing(-121.9, 37.4, 60, 64);
    const result = drawResultFromFeature('circle', {
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { radiusKilometers: 0.06 },
    });
    expect(result?.kind).toBe('circle');
    expect(result?.radiusM).toBeCloseTo(60, 1);
    const [lng, lat] = (result?.geometry.coordinates ?? []) as number[];
    expect(lng).toBeCloseTo(-121.9, 5);
    expect(lat).toBeCloseTo(37.4, 5);
  });

  it('keeps polygons and lines as drawn', () => {
    const ring = [
      [0, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ];
    expect(
      drawResultFromFeature('polygon', { geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} }),
    ).toEqual({ kind: 'polygon', geometry: { type: 'Polygon', coordinates: [ring] } });
    expect(
      drawResultFromFeature('line', {
        geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
        properties: {},
      })?.kind,
    ).toBe('line');
  });
});

describe('siteFeatureRing', () => {
  it('finds a site polygon by its label', () => {
    const ring = [
      [0, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ];
    expect(
      siteFeatureRing(
        [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { label: 'Tank 3' } }],
        'Tank 3',
      ),
    ).toEqual(ring);
    expect(siteFeatureRing([], 'Tank 3')).toBeNull();
  });
});
