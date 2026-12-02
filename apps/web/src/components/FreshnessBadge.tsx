import type { FreshnessState } from '@lir/shared';
import { useViewerOffline } from '../hooks/useFreshness';
import { Icon } from './Icon';

export type { FreshnessState } from '@lir/shared';

export interface FreshnessBadgeProps {
  state: FreshnessState;
  ageMs?: number | null;
  label?: string;
  compact?: boolean;
  reason?: string;
  title?: string;
  ignoreOfflineOverride?: boolean;
}

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function formatAgeSuffix(ms: number, suffix: 'behind' | 'old'): string {
  const age = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (age < MINUTE_MS) {
    return `${Math.max(1, Math.floor(age / SECOND_MS))}s ${suffix}`;
  }
  if (age < HOUR_MS) {
    return `${Math.floor(age / MINUTE_MS)} min ${suffix}`;
  }
  if (age < DAY_MS) {
    return `${Math.floor(age / HOUR_MS)}h ${suffix}`;
  }
  return `${Math.floor(age / DAY_MS)}d ${suffix}`;
}

function accessibleSentence(
  state: FreshnessState,
  ageText: string | null,
  reason: string | undefined,
  offlineOverride: boolean,
): string {
  switch (state) {
    case 'live':
      return 'Data freshness: Live, updating in real time.';
    case 'delayed':
      return ageText
        ? `Data freshness: Delayed, ${ageText}.`
        : 'Data freshness: Delayed, updates are behind.';
    case 'stale':
      return ageText
        ? `Data freshness: Stale, data is ${ageText}.`
        : 'Data freshness: Stale, data has stopped updating.';
    case 'disconnected':
      if (offlineOverride) {
        return 'Data freshness: Disconnected, you are offline.';
      }
      return reason
        ? `Data freshness: Disconnected, ${reason}.`
        : 'Data freshness: Disconnected, connection lost.';
    case 'unavailable':
      return reason
        ? `Data freshness: Unavailable, ${reason}.`
        : 'Data freshness: Unavailable, data is not available.';
  }
}

export function FreshnessBadge({
  state,
  ageMs,
  label: customLabel,
  compact = false,
  reason,
  title,
  ignoreOfflineOverride = false,
}: FreshnessBadgeProps) {
  const viewerOffline = useViewerOffline();
  const offlineOverride = !ignoreOfflineOverride && viewerOffline && state !== 'unavailable';
  const effectiveState: FreshnessState = offlineOverride ? 'disconnected' : state;

  const hasAge = ageMs !== undefined && ageMs !== null && Number.isFinite(ageMs);
  const ageText =
    hasAge && effectiveState === 'delayed'
      ? formatAgeSuffix(ageMs, 'behind')
      : hasAge && effectiveState === 'stale'
        ? formatAgeSuffix(ageMs, 'old')
        : null;

  const ariaLabel = accessibleSentence(effectiveState, ageText, reason, offlineOverride);

  return (
    <span
      className={`freshness freshness-${effectiveState} ${compact ? 'freshness-compact' : ''}`.trim()}
      data-freshness={effectiveState}
      aria-label={ariaLabel}
      title={title ?? ariaLabel}
    >
      {effectiveState === 'live' && (
        <>
          <span className="freshness-live-dot" aria-hidden="true" />
          <span className="freshness-word">{customLabel ?? 'Live'}</span>
        </>
      )}
      {effectiveState === 'delayed' && (
        <>
          <Icon name="clock" size={13} />
          <span className="freshness-word">{customLabel ?? 'Delayed'}</span>
          {!customLabel && !compact && ageText && <span className="freshness-age">{ageText}</span>}
        </>
      )}
      {effectiveState === 'stale' && (
        <>
          <Icon name="hourglass" size={13} />
          <span className="freshness-word">{customLabel ?? 'Stale'}</span>
          {!customLabel && !compact && ageText && <span className="freshness-age">{ageText}</span>}
        </>
      )}
      {effectiveState === 'disconnected' && (
        <>
          <Icon name="brokenLink" size={13} />
          <span className="freshness-word">{customLabel ?? 'Disconnected'}</span>
        </>
      )}
      {effectiveState === 'unavailable' && (
        <>
          <span className="freshness-dash" aria-hidden="true">
            —
          </span>
          <span className="freshness-word">{customLabel ?? 'not available'}</span>
        </>
      )}
    </span>
  );
}
