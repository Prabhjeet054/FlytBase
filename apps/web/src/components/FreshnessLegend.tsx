import { useEffect, useState } from 'react';
import { FreshnessBadge } from './FreshnessBadge';

const EXAMPLE_DELAY_MS = 4 * 1_000;
const EXAMPLE_STALE_MS = 120 * 1_000;

const legendItems = [
  {
    key: 'live',
    badge: <FreshnessBadge state="live" ignoreOfflineOverride />,
    description: 'Live — current within threshold (full colour on map).',
  },
  {
    key: 'delayed',
    badge: <FreshnessBadge state="delayed" ageMs={EXAMPLE_DELAY_MS} ignoreOfflineOverride />,
    description: 'Delayed — updates arriving late (amber ring on map).',
  },
  {
    key: 'stale',
    badge: <FreshnessBadge state="stale" ageMs={EXAMPLE_STALE_MS} ignoreOfflineOverride />,
    description: 'Stale — updates stopped (50% faded dashed marker + age tag).',
  },
  {
    key: 'disconnected',
    badge: <FreshnessBadge state="disconnected" ignoreOfflineOverride />,
    description: 'Disconnected — you or source offline (grey hollow marker + red slash).',
  },
  {
    key: 'unavailable',
    badge: <FreshnessBadge state="unavailable" ignoreOfflineOverride />,
    description: 'Unavailable — no reading has been reported yet.',
  },
];

export function FreshnessLegend() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <div className="freshness-legend">
      <button
        type="button"
        className="freshness-legend-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((current) => !current)}
      >
        What do these mean?
      </button>
      {open && (
        <div
          className="freshness-legend-popover"
          role="dialog"
          aria-label="Freshness indicator legend"
        >
          <div className="freshness-legend-header">
            <strong>Data freshness</strong>
            <button
              type="button"
              className="text-button freshness-legend-close"
              onClick={() => setOpen(false)}
            >
              Close
            </button>
          </div>
          <ul className="freshness-legend-list">
            {legendItems.map((item) => (
              <li key={item.key}>
                {item.badge}
                <span>{item.description}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
