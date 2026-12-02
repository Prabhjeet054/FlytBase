import { formatAge, type FreshnessState } from '@lir/shared';

function formatMarkerTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function FreshnessMarkerVisual({
  baseClass,
  label,
  freshness,
  ageMs,
  capturedAt,
  isLastKnown,
  x,
  y,
}: {
  baseClass: string;
  label: string;
  freshness: FreshnessState;
  ageMs: number | null;
  capturedAt?: number;
  isLastKnown: boolean;
  x: number;
  y: number;
}) {
  const hollow = isLastKnown || freshness === 'disconnected' || freshness === 'unavailable';
  const showAgeTag = freshness === 'stale';
  const showUnavailableTag = freshness === 'unavailable';
  const showTimeTag =
    !showAgeTag && !showUnavailableTag && hollow && (capturedAt !== undefined || ageMs !== null);
  const tagText = showAgeTag
    ? formatAge(ageMs ?? 0)
    : showUnavailableTag
      ? '—'
      : showTimeTag
        ? capturedAt !== undefined
          ? formatMarkerTime(capturedAt)
          : `${formatAge(ageMs ?? 0)} ago`
        : null;

  return (
    <g
      className={[
        baseClass,
        'freshness-marker',
        `freshness-marker-${freshness}`,
        hollow ? 'freshness-marker-hollow' : '',
        isLastKnown ? 'freshness-marker-last-known' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-freshness={freshness}
      data-last-known={isLastKnown ? 'true' : undefined}
      transform={`translate(${x} ${y})`}
    >
      {freshness === 'delayed' && <circle className="marker-delayed-ring" r="17" />}
      <circle className="marker-outer" r="13" />
      {!hollow && <circle className="participant-map-marker-core" r="5" />}
      {freshness === 'disconnected' && (
        <line className="marker-disconnected-slash" x1="-9" y1="9" x2="9" y2="-9" />
      )}
      <text className="marker-name-label" x="16" y="4">
        {label}
      </text>
      {tagText !== null && (
        <text className="marker-age-tag" x="0" y="25" textAnchor="middle">
          {tagText}
        </text>
      )}
    </g>
  );
}
