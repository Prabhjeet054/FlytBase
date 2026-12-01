// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionQualityTracker } from './quality';

describe('ConnectionQualityTracker', () => {
  afterEach(() => {
    delete (navigator as { connection?: unknown }).connection;
  });

  it('classifies quality as good, poor, bad, or offline from RTT and downlink', () => {
    const tracker = new ConnectionQualityTracker();

    expect(tracker.evaluateQuality('offline')).toBe('offline');
    expect(tracker.evaluateQuality('reconnecting')).toBe('bad');
    expect(tracker.evaluateQuality('connecting')).toBe('poor');

    // Low RTT and high downlink -> good
    tracker.recordRtt(40);
    tracker.recordRtt(60);
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { effectiveType: '4g', downlink: 10 },
    });
    expect(tracker.evaluateQuality('connected')).toBe('good');

    // High RTT (>350ms) -> poor
    const slowTracker = new ConnectionQualityTracker();
    slowTracker.recordRtt(500);
    expect(slowTracker.evaluateQuality('connected')).toBe('poor');

    // Very low socket throughput (<0.15 Mbps) -> bad
    const badTracker = new ConnectionQualityTracker();
    badTracker.recordRtt(50);
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { effectiveType: '2g', downlink: 0.1 },
    });
    expect(badTracker.evaluateQuality('connected')).toBe('bad');

    // Socket byte throughput estimate without navigator.connection
    delete (navigator as { connection?: unknown }).connection;
    const socketRateTracker = new ConnectionQualityTracker();
    socketRateTracker.recordRtt(50);
    socketRateTracker.recordBytes(2_000, 1_000);
    socketRateTracker.recordBytes(2_000, 3_000); // 4000 bytes / 2s = 16 kbps = 0.016 Mbps
    expect(socketRateTracker.evaluateQuality('connected', 3_000)).toBe('bad');
  });
});
