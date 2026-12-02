import { describe, expect, it } from 'vitest';
import type { AnnotationState } from '../state/types.js';
import { distanceToAnnotationM, knowledgeWarnings } from './knowledge.js';

const M_LAT = 1 / 111_320;
const M_LNG = 1 / (111_320 * Math.cos((37.4 * Math.PI) / 180));

function rect(west: number, south: number, widthM: number, heightM: number): number[][] {
  const east = west + widthM * M_LNG;
  const north = south + heightM * M_LAT;
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

function item(id: string, ring: number[][], extra: Partial<AnnotationState> = {}): AnnotationState {
  return {
    id,
    incidentId: 'i',
    kind: 'polygon',
    category: 'hazard',
    label: 'Solvent store',
    geometry: { type: 'Polygon', coordinates: [ring] },
    severity: 'critical',
    knowledgeType: 'hazardous_material',
    version: 1,
    status: 'active',
    createdBy: 'p',
    createdAt: 0,
    ...extra,
  } as AnnotationState;
}

// A long store: 200 m east–west, 20 m deep.
const store = item('store', rect(-121.9, 37.4, 200, 20));
const centreLat = 37.4 + 10 * M_LAT;

describe('site knowledge proximity', () => {
  it('measures to the nearest edge, not the centroid', () => {
    // 20 m west of the west wall: ~120 m from the centroid.
    const point = { lat: centreLat, lng: -121.9 - 20 * M_LNG };
    expect(distanceToAnnotationM(store, point)).toBeCloseTo(20, 0);
    expect(knowledgeWarnings({ annotations: [store], position: point })).toHaveLength(1);
    const far = { lat: centreLat, lng: -121.9 - 40 * M_LNG };
    expect(knowledgeWarnings({ annotations: [store], position: far })).toHaveLength(0);
    expect(distanceToAnnotationM(store, { lat: centreLat, lng: -121.9 + 50 * M_LNG })).toBe(0);
  });

  it('leaves out acknowledged and non-critical items', () => {
    const point = { lat: centreLat, lng: -121.9 - 10 * M_LNG };
    const caution = item('c', rect(-121.9, 37.4, 10, 10), { severity: 'caution' });
    expect(knowledgeWarnings({ annotations: [store, caution], position: point }).map((w) => w.item.id)).toEqual([
      'store',
    ]);
    expect(knowledgeWarnings({ annotations: [store], position: point, acknowledged: new Set(['store']) })).toEqual([]);
  });

  it('warns a crew about an item inside a sector assigned to them, wherever they are', () => {
    const sector = item('s', rect(-121.901, 37.3995, 400, 200), {
      category: 'search_sector',
      severity: undefined,
      knowledgeType: undefined,
      assignedTeam: 'Crew B',
    });
    const away = { lat: 37.41, lng: -121.9 };
    expect(knowledgeWarnings({ annotations: [store, sector], position: away, team: 'Crew A' })).toEqual([]);
    const warnings = knowledgeWarnings({ annotations: [store, sector], position: away, team: 'Crew B' });
    expect(warnings.map((warning) => [warning.item.id, warning.reason])).toEqual([['store', 'sector']]);
  });
});
