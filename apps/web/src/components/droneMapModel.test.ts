import { describe, expect, it } from 'vitest';
import {
  droneOrdinalName,
  recentTrail,
  seenNowLabel,
  watchingAreaLabel,
  TRAIL_WINDOW_MS,
} from './droneMapModel';

describe('drone map labels', () => {
  it('names the sensor that sees a point, or says none do', () => {
    expect(
      seenNowLabel([
        {
          name: 'Drone 2',
          camera: {
            altM: 80,
            headingDeg: 0,
            gimbalPitchDeg: -90,
            gimbalYawDeg: 0,
            fovHDeg: 60,
            fovVDeg: 40,
            zoom: 1,
            streamKind: 'thermal',
            capturedAt: 1,
            receivedAt: 1,
          },
        },
      ]),
    ).toBe('Seen now by: Drone 2 (thermal)');
    expect(seenNowLabel([])).toBe('No drone sees this now');
  });

  it('answers whether a drone is watching this person', () => {
    expect(watchingAreaLabel([{ name: 'Drone 1' }])).toBe('Drone 1 is watching your area');
    expect(watchingAreaLabel([])).toBeNull();
    expect(droneOrdinalName('drone-a', ['drone-b', 'drone-a'])).toBe('Drone 1');
  });

  it('keeps only the last two minutes of the trail', () => {
    const now = 1_000_000;
    const trail = recentTrail(
      [
        { lat: 1, lng: 1, capturedAt: now - TRAIL_WINDOW_MS - 1 },
        { lat: 2, lng: 2, capturedAt: now - 30_000 },
        { lat: 3, lng: 3, capturedAt: now },
      ],
      now,
    );
    expect(trail.map((point) => point.lat)).toEqual([2, 3]);
  });
});
