import { useSyncExternalStore } from 'react';
import { computeFreshness, type FreshnessKind, type FreshnessResult } from '@lir/shared';
import { serverNow, useRealtimeStore } from '../realtime';

export interface FreshnessSample {
  capturedAt?: number | null;
  receivedAt?: number | null;
  sourceConnected?: boolean;
  viewerConnected?: boolean;
  exists?: boolean;
  removed?: boolean;
}

export const FRESHNESS_TICK_INTERVAL_MS = 1_000;

const tickerListeners = new Set<() => void>();
let tickerVersion = 0;
let tickerTimer: ReturnType<typeof setInterval> | null = null;
let networkListening = false;

function notifyTickerSubscribers() {
  tickerVersion += 1;
  for (const listener of tickerListeners) {
    listener();
  }
}

function attachSharedTicker() {
  if (tickerTimer === null) {
    tickerTimer = setInterval(notifyTickerSubscribers, FRESHNESS_TICK_INTERVAL_MS);
  }
  if (!networkListening && typeof window !== 'undefined') {
    window.addEventListener('online', notifyTickerSubscribers);
    window.addEventListener('offline', notifyTickerSubscribers);
    networkListening = true;
  }
}

function detachSharedTicker() {
  if (tickerTimer !== null) {
    clearInterval(tickerTimer);
    tickerTimer = null;
  }
  if (networkListening && typeof window !== 'undefined') {
    window.removeEventListener('online', notifyTickerSubscribers);
    window.removeEventListener('offline', notifyTickerSubscribers);
    networkListening = false;
  }
}

function subscribeFreshnessTicker(listener: () => void) {
  const wasEmpty = tickerListeners.size === 0;
  tickerListeners.add(listener);
  if (wasEmpty) {
    attachSharedTicker();
  }
  return () => {
    tickerListeners.delete(listener);
    if (tickerListeners.size === 0) {
      detachSharedTicker();
    }
  };
}

function getFreshnessTickerSnapshot() {
  return tickerVersion;
}

/**
 * True when the viewer's browser or realtime connection is offline.
 */
export function useViewerOffline(): boolean {
  useSyncExternalStore(
    subscribeFreshnessTicker,
    getFreshnessTickerSnapshot,
    getFreshnessTickerSnapshot,
  );
  const connectionState = useRealtimeStore((state) => state.connectionState);
  const connectionTouched = useRealtimeStore((state) => state.connectionTouched);
  const quality = useRealtimeStore((state) => state.quality);

  const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!browserOnline) return true;
  if (!connectionTouched) return false;
  return connectionState === 'offline' || quality === 'offline';
}

/**
 * Shared 1-second freshness hook using synced serverNow() and connection state.
 * Maintains one global interval regardless of how many components subscribe.
 */
export function useFreshness(
  kind: FreshnessKind,
  sample?: FreshnessSample | null,
): FreshnessResult {
  useSyncExternalStore(
    subscribeFreshnessTicker,
    getFreshnessTickerSnapshot,
    getFreshnessTickerSnapshot,
  );
  const connectionState = useRealtimeStore((state) => state.connectionState);
  const connectionTouched = useRealtimeStore((state) => state.connectionTouched);
  useRealtimeStore((state) => state.clockOffsetMs);

  const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  const storeOnline =
    !connectionTouched || (connectionState !== 'offline' && connectionState !== 'reconnecting');
  const viewerConnected = sample?.viewerConnected ?? (browserOnline && storeOnline);

  return computeFreshness({
    kind,
    capturedAt: sample?.capturedAt,
    receivedAt: sample?.receivedAt,
    now: serverNow(),
    sourceConnected: sample?.sourceConnected ?? true,
    viewerConnected,
    exists: sample !== undefined && sample !== null ? (sample.exists ?? true) : false,
    removed: sample?.removed ?? false,
  });
}
