import { describe, expect, it } from 'vitest';
import { shouldAppendPositionEvent } from './thin.js';

const origin = { lat: 52.205, lng: 0.119, receivedAt: 1_000 };

describe('shouldAppendPositionEvent', () => {
  it('emits the first sample, then again after 5s or a move over 10m', () => {
    expect(shouldAppendPositionEvent(undefined, origin)).toBe(true);
    expect(
      shouldAppendPositionEvent(origin, { ...origin, receivedAt: origin.receivedAt + 4_999 }),
    ).toBe(false);
    expect(
      shouldAppendPositionEvent(origin, { ...origin, receivedAt: origin.receivedAt + 5_000 }),
    ).toBe(true);
    expect(shouldAppendPositionEvent(origin, { ...origin, lat: origin.lat + 0.00008 })).toBe(false);
    expect(shouldAppendPositionEvent(origin, { ...origin, lat: origin.lat + 0.0002 })).toBe(true);
  });
});
