import type { FreshnessState } from '@lir/shared';
import { FreshnessBadge } from '../components/FreshnessBadge';
import { FreshnessMarkerVisual } from '../components/MapMarkerVisual';
import { VideoFrameContainer } from '../components/VideoFrameOverlay';

const BADGE_DELAY_MS = 4 * 1_000;
const BADGE_STALE_MS = 120 * 1_000;
const MARKER_STALE_MS = 42 * 1_000;
const MARKER_DISCONNECTED_MS = 90 * 1_000;
const VIDEO_DELAY_MS = 3 * 1_000;
const VIDEO_FROZEN_MS = 32 * 1_000;

const badgeSamples: Array<{ state: FreshnessState; ageMs?: number }> = [
  { state: 'live' },
  { state: 'delayed', ageMs: BADGE_DELAY_MS },
  { state: 'stale', ageMs: BADGE_STALE_MS },
  { state: 'disconnected' },
  { state: 'unavailable' },
];

const markerSamples: Array<{
  state: FreshnessState;
  label: string;
  ageMs: number | null;
  isLastKnown: boolean;
}> = [
  { state: 'live', label: 'Alpha', ageMs: null, isLastKnown: false },
  { state: 'delayed', label: 'Bravo', ageMs: BADGE_DELAY_MS, isLastKnown: false },
  { state: 'stale', label: 'Charlie', ageMs: MARKER_STALE_MS, isLastKnown: false },
  { state: 'disconnected', label: 'Delta', ageMs: MARKER_DISCONNECTED_MS, isLastKnown: true },
  { state: 'unavailable', label: 'Echo', ageMs: null, isLastKnown: false },
];

const videoSamples: Array<{ state: 'delayed' | 'stale' | 'disconnected'; ageMs?: number }> = [
  { state: 'delayed', ageMs: VIDEO_DELAY_MS },
  { state: 'stale', ageMs: VIDEO_FROZEN_MS },
  { state: 'disconnected' },
];

function SyntheticFeedGraphic() {
  return (
    <svg
      className="gallery-video-svg"
      viewBox="0 0 280 150"
      width="280"
      height="150"
      aria-label="Synthetic drone video frame"
    >
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1b3a4b" />
          <stop offset="100%" stopColor="#0f1d28" />
        </linearGradient>
      </defs>
      <rect width="280" height="150" fill="url(#sky)" />
      <path d="M0 106 L74 68 L138 96 L210 56 L280 94 L280 150 L0 150 Z" fill="#1e4d3f" />
      <path d="M126 150 L146 92 L156 92 L176 150 Z" fill="#475569" />
      <circle cx="218" cy="36" r="14" fill="#fbbf24" opacity="0.85" />
    </svg>
  );
}

export function FreshnessGalleryPage() {
  return (
    <main className="freshness-gallery">
      <header className="freshness-gallery-header">
        <h1>Freshness Visual Language Gallery</h1>
        <p>Isolated component states for visual regression verification.</p>
      </header>

      <section aria-label="FreshnessBadge states">
        <h2>FreshnessBadge</h2>
        <div className="freshness-gallery-row">
          {badgeSamples.map(({ state, ageMs }) => (
            <div
              className="freshness-gallery-card"
              data-testid={`gallery-badge-${state}`}
              key={state}
            >
              <FreshnessBadge state={state} ageMs={ageMs} ignoreOfflineOverride />
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Map marker states">
        <h2>Map Markers</h2>
        <div className="freshness-gallery-row">
          {markerSamples.map(({ state, label, ageMs, isLastKnown }) => (
            <div
              className="freshness-gallery-card freshness-gallery-marker-card"
              data-testid={`gallery-marker-${state}`}
              key={state}
            >
              <svg width="160" height="84" viewBox="-40 -36 160 84" aria-label={`${state} marker`}>
                <FreshnessMarkerVisual
                  baseClass="participant-map-marker participant-map-marker-gps"
                  label={label}
                  freshness={state}
                  ageMs={ageMs}
                  isLastKnown={isLastKnown}
                  x={24}
                  y={4}
                />
              </svg>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Video overlay states">
        <h2>Video Overlays</h2>
        <div className="freshness-gallery-row">
          {videoSamples.map(({ state, ageMs }) => (
            <div
              className="freshness-gallery-card freshness-gallery-video-card"
              data-testid={`gallery-video-${state}`}
              key={state}
            >
              <VideoFrameContainer state={state} ageMs={ageMs}>
                <SyntheticFeedGraphic />
              </VideoFrameContainer>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
