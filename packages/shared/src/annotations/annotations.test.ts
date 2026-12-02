import { describe, expect, it } from 'vitest';
import {
  callsignReferences,
  canCreateCategory,
  canEditAnnotation,
  nextCallsign,
} from './policy.js';
import { ringSelfIntersects, validateAnnotationGeometry } from './validate.js';

const square = [
  [0, 0],
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];

describe('validateAnnotationGeometry', () => {
  it('accepts a simple closed polygon', () => {
    expect(validateAnnotationGeometry('polygon', { type: 'Polygon', coordinates: [square] })).toEqual({
      ok: true,
    });
  });

  it('rejects a self-intersecting (bow-tie) polygon', () => {
    const bowTie = [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
      [0, 0],
    ];
    expect(ringSelfIntersects(bowTie)).toBe(true);
    expect(validateAnnotationGeometry('polygon', { type: 'Polygon', coordinates: [bowTie] })).toEqual({
      ok: false,
      reason: 'An area cannot cross itself.',
    });
  });

  it('rejects polygons with fewer than 3 distinct points', () => {
    const degenerate = [
      [0, 0],
      [1, 1],
      [1, 1],
      [0, 0],
    ];
    expect(
      validateAnnotationGeometry('polygon', { type: 'Polygon', coordinates: [degenerate] }),
    ).toEqual({ ok: false, reason: 'An area needs at least 3 points.' });
  });

  it('rejects an open ring', () => {
    const open = [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ];
    expect(validateAnnotationGeometry('polygon', { type: 'Polygon', coordinates: [open] })).toMatchObject({
      ok: false,
    });
  });

  it('checks lines and circles', () => {
    expect(
      validateAnnotationGeometry('line', {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0, 0],
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(
      validateAnnotationGeometry('circle', { type: 'Point', coordinates: [0, 0] }, { radiusM: 50 }),
    ).toEqual({ ok: true });
    expect(validateAnnotationGeometry('circle', { type: 'Point', coordinates: [0, 0] }, {})).toMatchObject({
      ok: false,
    });
  });
});

describe('annotation permissions', () => {
  it('lets anyone create pins, notes and hazards', () => {
    for (const role of ['field', 'remote', 'observer', 'operator', 'owner']) {
      expect(canCreateCategory(role, 'hazard')).toBe(true);
      expect(canCreateCategory(role, 'note')).toBe(true);
    }
  });

  it('keeps no-go zones and search sectors to owners and commanders', () => {
    expect(canCreateCategory('field', 'no_go')).toBe(false);
    expect(canCreateCategory('operator', 'no_go')).toBe(false);
    expect(canCreateCategory('commander', 'no_go')).toBe(true);
    expect(canCreateCategory('field', 'search_sector')).toBe(false);
    expect(canCreateCategory('owner', 'search_sector')).toBe(true);
  });

  it('lets command and the drone operator update the incident area', () => {
    expect(canCreateCategory('operator', 'incident_area')).toBe(true);
    expect(canCreateCategory('field', 'incident_area')).toBe(false);
    expect(canCreateCategory('commander', 'incident_area')).toBe(true);
  });

  it('lets authors and command edit ordinary annotations', () => {
    const pin = { category: 'hazard' as const, createdBy: 'a' };
    expect(canEditAnnotation('field', 'a', pin)).toBe(true);
    expect(canEditAnnotation('field', 'b', pin)).toBe(false);
    expect(canEditAnnotation('commander', 'b', pin)).toBe(true);
  });
});

describe('callsigns', () => {
  it('are sequential per category', () => {
    const existing = [
      { category: 'hazard' as const, callsign: 'H-1' },
      { category: 'hazard' as const, callsign: 'H-2' },
      { category: 'no_go' as const, callsign: 'Z-1' },
    ];
    expect(nextCallsign('hazard', existing)).toBe('H-3');
    expect(nextCallsign('no_go', existing)).toBe('Z-2');
    expect(nextCallsign('search_sector', existing)).toBe('S-1');
  });

  it('are found in message text', () => {
    expect(callsignReferences('Keep clear of #Z-2 and check #H-10, not #X-1')).toEqual(['Z-2', 'H-10']);
  });
});
