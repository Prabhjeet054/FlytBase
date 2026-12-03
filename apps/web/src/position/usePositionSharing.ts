import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeClient } from '../realtime';
import { realtimeStore, serverNow } from '../realtime';
import { PositionSharer, type SharingStatus } from './PositionSharer';

export type LocationChoice = 'shared' | 'later' | 'denied' | 'manual' | 'stopped';

export function locationChoiceKey(incidentId: string): string {
  return `location-choice:${incidentId}`;
}

export function readLocationChoice(incidentId: string): LocationChoice | null {
  const value = window.localStorage.getItem(locationChoiceKey(incidentId));
  return value === 'shared' ||
    value === 'later' ||
    value === 'denied' ||
    value === 'manual' ||
    value === 'stopped'
    ? value
    : null;
}

function writeLocationChoice(incidentId: string, choice: LocationChoice): void {
  window.localStorage.setItem(locationChoiceKey(incidentId), choice);
}

export interface PositionSharingApi {
  status: SharingStatus | null;
  /** Start live GPS sharing. Call from a tap so iOS may ask for compass access. */
  shareGps: () => void;
  stop: () => void;
  setManual: (point: { lat: number; lng: number }) => void;
  /** MAYDAY: share GPS at the fastest rate. */
  emergency: () => void;
}

/**
 * Position sharing for this participant. Sharing is scoped to one incident:
 * it stops when the participant leaves, the incident ends, or the page unmounts.
 */
export function usePositionSharing(input: {
  client: RealtimeClient | null;
  incidentId: string;
  /** False for remote participants and when the incident is over. */
  autoStart: boolean;
  active: boolean;
}): PositionSharingApi {
  const { client, incidentId, autoStart, active } = input;
  const sharerRef = useRef<PositionSharer | null>(null);
  const [status, setStatus] = useState<SharingStatus | null>(null);

  useEffect(() => {
    if (!client || !active) return;
    const sharer = new PositionSharer({
      send: (payload) => client.sendCommand('position.sample', payload),
      isOnline: () => client.isOnline(),
      networkBad: () => {
        const quality = realtimeStore.getState().quality;
        return quality === 'bad';
      },
      serverNow,
      onStatus: setStatus,
      onHidden: () => client.emitHeartbeat({ visibility: 'hidden' }),
    });
    sharerRef.current = sharer;
    setStatus(sharer.current);
    if (autoStart && readLocationChoice(incidentId) === 'shared') {
      sharer.startGps();
    }
    return () => {
      sharer.dispose();
      if (sharerRef.current === sharer) sharerRef.current = null;
    };
  }, [active, autoStart, client, incidentId]);

  const shareGps = useCallback(() => {
    writeLocationChoice(incidentId, 'shared');
    sharerRef.current?.startGps();
  }, [incidentId]);

  const stop = useCallback(() => {
    writeLocationChoice(incidentId, 'stopped');
    sharerRef.current?.stop();
  }, [incidentId]);

  const setManual = useCallback(
    (point: { lat: number; lng: number }) => {
      writeLocationChoice(incidentId, 'manual');
      void sharerRef.current?.setManual(point);
    },
    [incidentId],
  );

  const emergency = useCallback(() => {
    writeLocationChoice(incidentId, 'shared');
    sharerRef.current?.startEmergency();
  }, [incidentId]);

  return { status, shareGps, stop, setManual, emergency };
}

type WakeLockSentinelLike = { release: () => Promise<void>; released?: boolean };

/** Hold a Screen Wake Lock while enabled; re-acquire it when the page is shown again. */
export function useWakeLock(enabled: boolean): { supported: boolean; held: boolean } {
  const [held, setHeld] = useState(false);
  const supported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof (navigator as Navigator & { wakeLock?: { request?: unknown } }).wakeLock?.request ===
      'function';

  useEffect(() => {
    if (!enabled || !supported) {
      setHeld(false);
      return;
    }
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const wakeLock = (
          navigator as Navigator & {
            wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
          }
        ).wakeLock;
        const next = await wakeLock.request('screen');
        if (cancelled) {
          await next.release();
          return;
        }
        sentinel = next;
        setHeld(true);
      } catch {
        setHeld(false);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) {
        void acquire();
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => undefined);
      setHeld(false);
    };
  }, [enabled, supported]);

  return { supported, held };
}
