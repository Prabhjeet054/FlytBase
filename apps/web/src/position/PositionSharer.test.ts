import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PositionSharer, type PositionSamplePayload } from './PositionSharer';

type Listener = () => void;

class FakeGeolocation {
  private watchers = new Map<number, PositionCallback>();
  private nextId = 1;
  current = { latitude: 37.4, longitude: -121.9 };
  getCurrentPositionCalls = 0;

  watchPosition(success: PositionCallback): number {
    const id = this.nextId++;
    this.watchers.set(id, success);
    queueMicrotask(() => success(this.position()));
    return id;
  }

  clearWatch(id: number): void {
    this.watchers.delete(id);
  }

  getCurrentPosition(success: PositionCallback): void {
    this.getCurrentPositionCalls += 1;
    queueMicrotask(() => success(this.position()));
  }

  moveTo(latitude: number, longitude: number): void {
    this.current = { latitude, longitude };
    for (const watcher of this.watchers.values()) watcher(this.position());
  }

  get watching(): number {
    return this.watchers.size;
  }

  private position(): GeolocationPosition {
    return {
      timestamp: Date.now(),
      coords: {
        latitude: this.current.latitude,
        longitude: this.current.longitude,
        accuracy: 6,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
    } as unknown as GeolocationPosition;
  }
}

class FakeDocument {
  visibilityState: 'visible' | 'hidden' = 'visible';
  private listeners = new Set<Listener>();
  addEventListener(_type: string, listener: Listener) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: Listener) {
    this.listeners.delete(listener);
  }
  setVisibility(state: 'visible' | 'hidden') {
    this.visibilityState = state;
    for (const listener of this.listeners) listener();
  }
}

function setup(options: { online?: boolean; offsetMs?: number } = {}) {
  const geolocation = new FakeGeolocation();
  const doc = new FakeDocument();
  const sent: PositionSamplePayload[] = [];
  const hidden = vi.fn();
  let online = options.online ?? true;
  const sharer = new PositionSharer({
    send: async (payload) => {
      sent.push(payload);
    },
    isOnline: () => online,
    networkBad: () => false,
    serverNow: () => Date.now() + (options.offsetMs ?? 0),
    geolocation: geolocation as unknown as Geolocation,
    doc: doc as unknown as Document,
    win: null,
    onHidden: hidden,
  });
  return {
    sharer,
    geolocation,
    doc,
    sent,
    hidden,
    setOnline: (next: boolean) => {
      online = next;
    },
  };
}

describe('PositionSharer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends about four positions in a minute when standing still', async () => {
    const { sharer, sent } = setup();
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(59_500);
    expect(sent).toHaveLength(4);
    expect(sent.every((sample) => sample.source === 'gps')).toBe(true);
    sharer.dispose();
  });

  it('sends a significant move immediately', async () => {
    const { sharer, sent, geolocation } = setup();
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toHaveLength(1);
    geolocation.moveTo(37.4 + 20 / 111_320, -121.9);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(2);
    sharer.dispose();
  });

  it('reports hidden and sends a fresh fix as soon as the page is visible again', async () => {
    const { sharer, sent, doc, hidden, geolocation } = setup();
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(1_000);
    const before = sent.length;
    doc.setVisibility('hidden');
    expect(hidden).toHaveBeenCalledTimes(1);
    doc.setVisibility('visible');
    await vi.advanceTimersByTimeAsync(10);
    expect(geolocation.getCurrentPositionCalls).toBe(1);
    expect(sent.length).toBe(before + 1);
    sharer.dispose();
  });

  it('marks samples taken offline as queued', async () => {
    const { sharer, sent } = setup({ online: false });
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent[0]?.queued).toBe(true);
    expect(sharer.current.queuedOffline).toBe(true);
    sharer.dispose();
  });

  it('stops GPS when a manual position is set and flags it manual', async () => {
    const { sharer, sent, geolocation } = setup();
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(100);
    await sharer.setManual({ lat: 37.41, lng: -121.91 });
    expect(geolocation.watching).toBe(0);
    expect(sent.at(-1)).toMatchObject({ source: 'manual', lat: 37.41, lng: -121.91 });
    expect(sharer.current.mode).toBe('manual');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.at(-1)?.source).toBe('manual');
  });

  it('sends whole-millisecond capture times even with a fractional clock offset', async () => {
    const { sharer, sent } = setup({ offsetMs: 12.37 });
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(31_000);
    await sharer.setManual({ lat: 37.41, lng: -121.91 });
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(sent.every((sample) => Number.isInteger(sample.capturedAt))).toBe(true);
  });

  it('sends nothing after stop', async () => {
    const { sharer, sent } = setup();
    sharer.startGps();
    await vi.advanceTimersByTimeAsync(100);
    sharer.stop();
    const count = sent.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(count);
  });
});
