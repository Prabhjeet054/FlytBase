import { describe, expect, it } from 'vitest';
import {
  POSITION_SHARING,
  decidePositionSend,
  headingFromOrientation,
  thinQueuedTrack,
  type SentFix,
} from './sharing.js';

const origin = { lat: 37.4, lng: -121.9 };
const metresNorth = (m: number) => ({ lat: origin.lat + m / 111_320, lng: origin.lng });

/** Drive the decision function once per second, as the client timer does. */
function simulate(input: {
  durationMs: number;
  positionAt: (t: number) => { lat: number; lng: number };
  networkBad?: boolean;
}): number[] {
  const sentAt: number[] = [];
  let last: SentFix | null = null;
  for (let t = 0; t <= input.durationMs; t += 1_000) {
    const fix = input.positionAt(t);
    const decision = decidePositionSend({ last, fix, now: t, networkBad: input.networkBad ?? false });
    if (decision.send) {
      sentAt.push(t);
      last = { ...fix, sentAt: t };
    }
  }
  return sentAt;
}

describe('decidePositionSend', () => {
  it('always sends the first fix', () => {
    expect(decidePositionSend({ last: null, fix: origin, now: 0, networkBad: false })).toMatchObject({
      send: true,
      reason: 'first',
    });
  });

  it('sends about 4 positions in 60 s when standing still, not 20', () => {
    const sent = simulate({ durationMs: 59_000, positionAt: () => origin });
    expect(sent).toEqual([0, 15_000, 30_000, 45_000]);
  });

  it('sends every 3 s while walking at 1.5 m/s', () => {
    const sent = simulate({ durationMs: 30_000, positionAt: (t) => metresNorth((t / 1_000) * 1.5) });
    const gaps = sent.slice(1).map((value, index) => value - sent[index]!);
    expect(new Set(gaps)).toEqual(new Set([POSITION_SHARING.movingIntervalMs]));
  });

  it('sends a significant move (> 15 m) immediately', () => {
    const last = { ...origin, sentAt: 0 };
    expect(
      decidePositionSend({ last, fix: metresNorth(16), now: 500, networkBad: true }),
    ).toMatchObject({ send: true, reason: 'significant_move' });
    expect(decidePositionSend({ last, fix: metresNorth(10), now: 500, networkBad: false }).send).toBe(
      false,
    );
  });

  it('slows to every 30 s on a bad network', () => {
    const sent = simulate({
      durationMs: 90_000,
      positionAt: (t) => metresNorth((t / 1_000) * 0.1),
      networkBad: true,
    });
    expect(sent).toEqual([0, 30_000, 60_000, 90_000]);
  });
});

describe('thinQueuedTrack', () => {
  it('keeps one point per 20 s plus the latest for a 2-minute offline walk', () => {
    const points = Array.from({ length: 41 }, (_, index) => ({ capturedAt: index * 3_000 }));
    const kept = thinQueuedTrack(points);
    expect(kept.at(-1)).toEqual({ capturedAt: 120_000 });
    // 0, 21, 42, 63, 84, 105 s thinned points plus the latest
    expect(kept.map((point) => point.capturedAt)).toEqual([
      0, 21_000, 42_000, 63_000, 84_000, 105_000, 120_000,
    ]);
  });

  it('returns short tracks unchanged and sorts by capture time', () => {
    expect(thinQueuedTrack([])).toEqual([]);
    expect(thinQueuedTrack([{ capturedAt: 5 }, { capturedAt: 1 }])).toEqual([
      { capturedAt: 1 },
      { capturedAt: 5 },
    ]);
  });
});

describe('headingFromOrientation', () => {
  it('prefers the iOS compass heading', () => {
    expect(headingFromOrientation({ webkitCompassHeading: 90, alpha: 10, absolute: true })).toBe(90);
  });

  it('converts absolute alpha to a compass heading', () => {
    expect(headingFromOrientation({ alpha: 90, absolute: true })).toBe(270);
    expect(headingFromOrientation({ alpha: 0, absolute: true })).toBe(0);
  });

  it('ignores relative orientation readings', () => {
    expect(headingFromOrientation({ alpha: 90, absolute: false })).toBeUndefined();
  });
});
