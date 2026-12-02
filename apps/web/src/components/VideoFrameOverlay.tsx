import type { ReactNode } from 'react';
import type { FreshnessState } from '@lir/shared';
import { useFreshness, useViewerOffline, type FreshnessSample } from '../hooks/useFreshness';
import { Icon } from './Icon';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function formatCompactDuration(ms: number | null | undefined): string {
  const age = ms !== undefined && ms !== null && Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (age < MINUTE_MS) {
    return `${Math.max(1, Math.floor(age / SECOND_MS))}s`;
  }
  if (age < HOUR_MS) {
    return `${Math.floor(age / MINUTE_MS)} min`;
  }
  if (age < DAY_MS) {
    return `${Math.floor(age / HOUR_MS)}h`;
  }
  return `${Math.floor(age / DAY_MS)}d`;
}

export interface VideoFrameContainerProps {
  sample?: FreshnessSample | null;
  state?: FreshnessState;
  ageMs?: number | null;
  pausedForBandwidth?: boolean;
  pausedMessage?: string;
  onRequestStill?: () => void;
  className?: string;
  children: ReactNode;
}

/**
 * Container for drone video/image frames that attaches status overlays directly inside
 * the image wrapper so delayed, frozen, or no-signal banners cannot be cropped or missed.
 */
export function VideoFrameContainer({
  sample,
  state: explicitState,
  ageMs: explicitAgeMs,
  pausedForBandwidth = false,
  pausedMessage = 'Video paused to save bandwidth — tap to load a still',
  onRequestStill,
  className,
  children,
}: VideoFrameContainerProps) {
  const computed = useFreshness('droneVideo', sample ?? null);
  const viewerOffline = useViewerOffline();

  const rawState = explicitState ?? computed.state;
  const effectiveState: FreshnessState =
    viewerOffline && rawState !== 'unavailable' ? 'disconnected' : rawState;
  const effectiveAgeMs = explicitAgeMs !== undefined ? explicitAgeMs : computed.ageMs;

  let bannerText: string | null = null;
  if (pausedForBandwidth && effectiveState !== 'disconnected') {
    bannerText = pausedMessage;
  } else if (effectiveState === 'delayed') {
    bannerText = `DELAYED ${formatCompactDuration(effectiveAgeMs)}`;
  } else if (effectiveState === 'stale') {
    bannerText = `FROZEN — last frame ${formatCompactDuration(effectiveAgeMs)} ago`;
  } else if (effectiveState === 'disconnected' || effectiveState === 'unavailable') {
    bannerText = 'NO SIGNAL';
  }

  const showOverlay = (pausedForBandwidth || effectiveState !== 'live') && Boolean(bannerText);

  return (
    <div
      className={`video-frame-container video-frame-${effectiveState} ${pausedForBandwidth ? 'video-frame-paused' : ''} ${className ?? ''}`.trim()}
      data-freshness={effectiveState}
    >
      <div className="video-frame-media">{children}</div>
      {showOverlay && bannerText && (
        <div
          className={`video-frame-overlay video-frame-overlay-${pausedForBandwidth ? 'paused' : effectiveState}`}
          role="status"
        >
          {(effectiveState === 'stale' || pausedForBandwidth) && (
            <div className="video-frame-stripes" aria-hidden="true" />
          )}
          {pausedForBandwidth && effectiveState !== 'disconnected' && onRequestStill ? (
            <button
              type="button"
              className="video-frame-banner video-frame-still-button"
              onClick={onRequestStill}
            >
              <Icon name="camera" size={13} />
              <span>{bannerText}</span>
            </button>
          ) : (
            <span className="video-frame-banner">
              {effectiveState === 'delayed' && !pausedForBandwidth && (
                <Icon name="clock" size={13} />
              )}
              {effectiveState === 'stale' && !pausedForBandwidth && (
                <Icon name="hourglass" size={13} />
              )}
              {(effectiveState === 'disconnected' || effectiveState === 'unavailable') &&
                !pausedForBandwidth && <Icon name="brokenLink" size={13} />}
              {pausedForBandwidth && <Icon name="camera" size={13} />}
              <span>{bannerText}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
