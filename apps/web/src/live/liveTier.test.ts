import { describe, expect, it } from 'vitest';
import { LIVE_TIER_INTERVAL_MS, liveTier, measuredFps } from './liveTier';

describe('liveTier', () => {
  it('sends 4 fps on a good link, 1 fps on a poor one and a still every 4 s on a bad one', () => {
    expect(LIVE_TIER_INTERVAL_MS[liveTier('good', [120, 140])]).toBe(250);
    expect(LIVE_TIER_INTERVAL_MS[liveTier('poor', [120])]).toBe(1_000);
    expect(LIVE_TIER_INTERVAL_MS[liveTier('good', [120, 900])]).toBe(1_000);
    expect(LIVE_TIER_INTERVAL_MS[liveTier('good', [3_000])]).toBe(4_000);
    expect(LIVE_TIER_INTERVAL_MS[liveTier('bad', [])]).toBe(4_000);
  });

  it('measures fps from arrivals', () => {
    const now = 10_000;
    expect(measuredFps([now - 1_000, now - 750, now - 500, now - 250, now], now)).toBe(4);
    expect(measuredFps([now - 4_000, now], now)).toBe(0.3);
    expect(measuredFps([], now)).toBe(0);
  });
});
