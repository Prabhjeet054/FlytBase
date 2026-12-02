// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import type { SiteFeature } from '../api';
import {
  batterySummary,
  describeActivity,
  describeCamera,
  dronePhase,
  formatTelemetryValue,
  nearestSiteFeature,
  prettifyFieldKey,
  statusChip,
} from './dronePresentation';
import { togglePinnedField, writePinnedFields } from './pinnedFields';

const warehouse: SiteFeature = {
  type: 'Feature',
  properties: { label: 'Warehouse W2', category: 'building' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-121.901, 37.399],
        [-121.900, 37.399],
        [-121.900, 37.4],
        [-121.901, 37.4],
        [-121.901, 37.399],
      ],
    ],
  },
};

describe('drone presentation', () => {
  it('formats values and prettifies unknown keys', () => {
    expect(formatTelemetryValue(true)).toBe('Yes');
    expect(formatTelemetryValue(false)).toBe('No');
    expect(formatTelemetryValue(null)).toBe('—');
    expect(formatTelemetryValue(42.54, 'm')).toBe('42.5 m');
    expect(formatTelemetryValue(64, '%')).toBe('64 %');
    expect(prettifyFieldKey('lidarRangeM')).toBe('Lidar Range M');
    expect(prettifyFieldKey('water_level_cm')).toBe('Water level cm');
    expect(batterySummary({})).toBe('—');
    expect(batterySummary({ battery_voltage_v: { value: 22.4, unit: 'V' } })).toBe('22.4 V');
  });

  it('derives orbit activity from the nearest site feature', () => {
    expect(nearestSiteFeature([warehouse], 37.3995, -121.9005)).toBe('Warehouse W2');
    expect(describeActivity('flying', 'orbit', 'Warehouse W2')).toBe('Orbiting Warehouse W2');
    expect(dronePhase({ flightMode: 'hover' })).toBe('hovering');
    expect(dronePhase({ flightMode: 'docked' })).toBe('landed');
    expect(describeActivity('landed', 'docked', 'Gate')).toBe('Landed at Gate');
    expect(dronePhase({ linkLost: true })).toBe('link_lost');
  });

  it('formats return and link-lost chips', () => {
    expect(statusChip({ phase: 'rth', etaSec: 130 })).toBe('Returning to dock in 2:10');
    expect(statusChip({ phase: 'link_lost', ageSec: 12 })).toBe('Link lost 0:12');
  });

  it('describes where the camera points', () => {
    expect(describeCamera({ headingDeg: 0, gimbalPitchDeg: -80, feature: 'Warehouse W2' })).toBe(
      'Points north toward Warehouse W2, straight down',
    );
    expect(describeCamera({ headingDeg: null, gimbalPitchDeg: null, feature: null })).toBe('—');
  });

  it('stores at most three pinned fields', () => {
    writePinnedFields('drone-a', []);
    expect(togglePinnedField('drone-a', 'a')).toEqual(['a']);
    expect(togglePinnedField('drone-a', 'b')).toEqual(['a', 'b']);
    expect(togglePinnedField('drone-a', 'c')).toEqual(['a', 'b', 'c']);
    expect(togglePinnedField('drone-a', 'd')).toEqual(['a', 'b', 'c']);
    expect(togglePinnedField('drone-a', 'b')).toEqual(['a', 'c']);
  });
});
