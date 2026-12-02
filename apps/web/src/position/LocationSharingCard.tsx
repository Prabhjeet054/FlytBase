import { formatAgeWords } from '@lir/shared';
import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { serverNow } from '../realtime';
import type { SharingStatus } from './PositionSharer';
import { useWakeLock } from './usePositionSharing';

const KEEP_SCREEN_KEY = 'lir.keep-screen-on';

function rateText(status: SharingStatus): string {
  if (status.queuedOffline) return 'Offline — saving your track to send later';
  const seconds = Math.round(status.intervalMs / 1_000);
  if (status.lastReason === 'bad_network' || seconds >= 30) return `Weak signal · every ${seconds} s`;
  if (seconds >= 15) return `Standing still · every ${seconds} s`;
  return `Moving · every ${seconds} s`;
}

/**
 * Tells the participant whether their position is being shared, how often,
 * and what keeps it going (page open, screen on). Remote participants do not
 * share GPS unless they choose to.
 */
export function LocationSharingCard({
  status,
  isRemote,
  onShareGps,
  onStop,
  onPlaceManually,
}: {
  status: SharingStatus | null;
  isRemote: boolean;
  onShareGps: () => void;
  onStop: () => void;
  onPlaceManually: () => void;
}) {
  const [keepScreenOn, setKeepScreenOn] = useState(
    () => window.localStorage.getItem(KEEP_SCREEN_KEY) === '1',
  );
  const sharing = status?.mode === 'gps';
  const wakeLock = useWakeLock(keepScreenOn && sharing);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (status?.mode !== 'manual') return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 15_000);
    return () => window.clearInterval(timer);
  }, [status?.mode]);

  function toggleKeepScreen(next: boolean) {
    setKeepScreenOn(next);
    window.localStorage.setItem(KEEP_SCREEN_KEY, next ? '1' : '0');
  }

  const mode = status?.mode ?? 'off';
  return (
    <section
      className={`location-sharing-card location-sharing-${mode}`}
      aria-label="Location sharing"
      data-sharing-mode={mode}
      data-sent-count={status?.sentCount ?? 0}
    >
      <div className="location-sharing-head">
        <Icon name={mode === 'off' ? 'mapPin' : 'navigation'} size={16} />
        <strong>
          {mode === 'gps'
            ? 'Sharing your location'
            : mode === 'manual'
              ? `Position set by hand ${formatAgeWords(serverNow() - (status?.manualAt ?? serverNow()))} ago`
              : isRemote
                ? 'Remote — Command post'
                : 'Location not shared'}
        </strong>
      </div>
      {mode === 'gps' && status && <p className="location-sharing-rate">{rateText(status)}</p>}
      {mode === 'gps' && (
        <p className="location-sharing-hint">Keep this page open to keep sharing your location.</p>
      )}
      {mode === 'off' && isRemote && (
        <p className="location-sharing-hint">
          Remote participants are not shown on the map. Share only if you are on scene.
        </p>
      )}
      {status?.permission === 'denied' && (
        <p className="location-sharing-hint" role="alert">
          Location permission is off. Use “I am here” to place yourself by hand.
        </p>
      )}
      <div className="location-sharing-actions">
        {mode === 'gps' ? (
          <button type="button" className="button button-secondary" onClick={onStop}>
            Stop sharing
          </button>
        ) : (
          <button type="button" className="button button-primary" onClick={onShareGps}>
            {isRemote ? 'Share anyway' : 'Share live location'}
          </button>
        )}
        <button type="button" className="button button-secondary" onClick={onPlaceManually}>
          <Icon name="mapPin" size={16} /> I am here
        </button>
      </div>
      {mode === 'gps' && wakeLock.supported && (
        <label className="location-sharing-wake">
          <input
            type="checkbox"
            checked={keepScreenOn}
            onChange={(event) => toggleKeepScreen(event.target.checked)}
          />
          Keep screen on{wakeLock.held ? ' · on' : ''}
        </label>
      )}
      <p className="location-sharing-privacy">
        <Icon name="shield" size={12} /> Shared only inside this incident. Stops when you leave or
        it ends.
      </p>
    </section>
  );
}
