// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realtimeStore, resetClockSync, setClockOffsetMs } from '../realtime';
import { FRESHNESS_TICK_INTERVAL_MS, useFreshness, type FreshnessSample } from './useFreshness';

function FreshnessProbe({
  kind,
  sample,
  testId = 'probe',
}: {
  kind:
    | 'droneTelemetry'
    | 'dronePosition'
    | 'droneVideo'
    | 'participantPosition'
    | 'participantPresence'
    | 'default';
  sample?: FreshnessSample | null;
  testId?: string;
}) {
  const result = useFreshness(kind, sample);
  return (
    <div data-testid={testId} data-state={result.state} data-reason={result.reason}>
      {result.label}
    </div>
  );
}

describe('useFreshness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    realtimeStore.getState().reset(null);
    resetClockSync();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    realtimeStore.getState().reset(null);
    resetClockSync();
  });

  it('re-evaluates every second on one shared global interval across 100 mounted components', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    const startTime = Date.now();
    render(
      <>
        {Array.from({ length: 100 }, (_, index) => (
          <FreshnessProbe
            key={index}
            testId={`probe-${index}`}
            kind="dronePosition"
            sample={{ capturedAt: startTime, receivedAt: startTime }}
          />
        ))}
      </>,
    );

    const tickerCalls = setIntervalSpy.mock.calls.filter(
      ([, delay]) => delay === FRESHNESS_TICK_INTERVAL_MS,
    );
    expect(tickerCalls).toHaveLength(1);
    expect(screen.getByTestId('probe-0')).toHaveAttribute('data-state', 'live');
    expect(screen.getByTestId('probe-99')).toHaveTextContent('Live');

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId('probe-0')).toHaveAttribute('data-state', 'delayed');
    expect(screen.getByTestId('probe-0')).toHaveTextContent('Delayed 3s');

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId('probe-0')).toHaveAttribute('data-state', 'stale');
    expect(screen.getByTestId('probe-0')).toHaveTextContent('Stale — last seen 6s ago');

    cleanup();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('re-evaluates immediately on realtime connection changes and browser offline/online events', () => {
    const startTime = Date.now();
    realtimeStore.getState().reset('inc-1');
    realtimeStore.getState().setConnectionState('connected');

    render(
      <FreshnessProbe
        kind="droneTelemetry"
        sample={{ capturedAt: startTime, receivedAt: startTime }}
      />,
    );

    expect(screen.getByTestId('probe')).toHaveTextContent('Live');

    act(() => {
      realtimeStore.getState().setConnectionState('offline');
    });
    expect(screen.getByTestId('probe')).toHaveAttribute('data-state', 'disconnected');
    expect(screen.getByTestId('probe')).toHaveTextContent('Disconnected — you are offline');

    act(() => {
      realtimeStore.getState().setConnectionState('connected');
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('Live');

    act(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('Disconnected — you are offline');

    act(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('Live');
  });

  it('ages data with synced serverNow() rather than skewed local clock', () => {
    const serverTime = 1_700_000_000_000;
    const skewedLocalTime = serverTime + 5 * 60_000;
    vi.setSystemTime(skewedLocalTime);
    setClockOffsetMs(-5 * 60_000);

    render(
      <FreshnessProbe
        kind="dronePosition"
        sample={{ capturedAt: serverTime - 500, receivedAt: serverTime - 400 }}
      />,
    );

    expect(screen.getByTestId('probe')).toHaveAttribute('data-state', 'live');
    expect(screen.getByTestId('probe')).toHaveTextContent('Live');
  });
});
