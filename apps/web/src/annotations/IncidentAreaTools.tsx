import { useState } from 'react';
import { Icon } from '../components/Icon';
import { clockTime } from '../map/peopleModel';

export interface HotspotSuggestion {
  key: string;
  droneName: string;
  lat: number;
  lng: number;
  at: number;
}

/** "Drone 1 sees heat outside the current area — update incident area?" (command only). */
export function HotspotSuggestionCard({
  suggestion,
  busy,
  onAccept,
  onEdit,
  onDismiss,
}: {
  suggestion: HotspotSuggestion;
  busy: boolean;
  onAccept: () => void;
  onEdit: () => void;
  onDismiss: () => void;
}) {
  return (
    <section
      className="hotspot-suggestion map-card"
      role="dialog"
      aria-label="Suggested incident area update"
      data-hotspot-suggestion={suggestion.key}
    >
      <p>
        <strong>
          {suggestion.droneName} sees heat outside the current area — update incident area?
        </strong>
      </p>
      <p className="hotspot-suggestion-meta">Detected {clockTime(suggestion.at)}</p>
      <div className="person-card-actions">
        <button type="button" className="button button-primary" disabled={busy} onClick={onAccept}>
          Update area
        </button>
        <button type="button" className="button button-secondary" onClick={onEdit}>
          Edit first
        </button>
        <button type="button" className="button button-secondary" onClick={onDismiss}>
          Not now
        </button>
      </div>
    </section>
  );
}

const DIRECTIONS = [
  ['N', 0],
  ['NE', 45],
  ['E', 90],
  ['SE', 135],
  ['S', 180],
  ['SW', 225],
  ['W', 270],
  ['NW', 315],
] as const;

/** Command's manual wind entry, for when no drone reports wind. */
export function WindControl({
  onSet,
}: {
  onSet: (wind: { speedMps: number; fromDeg: number }) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [speed, setSpeed] = useState('5');
  const [fromDeg, setFromDeg] = useState<number>(270);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button
        type="button"
        className="map-wind-button button button-secondary"
        onClick={() => setOpen(true)}
      >
        <Icon name="navigation" size={15} /> Wind
      </button>
    );
  }
  return (
    <form
      className="wind-control map-card"
      aria-label="Set the wind"
      onSubmit={(event) => {
        event.preventDefault();
        const speedMps = Number(speed);
        if (!Number.isFinite(speedMps) || speedMps < 0) {
          setError('Give the wind speed in m/s.');
          return;
        }
        void onSet({ speedMps, fromDeg }).then((problem) => {
          setError(problem);
          if (!problem) setOpen(false);
        });
      }}
    >
      <h3>Wind</h3>
      <label className="annotation-field">
        <span>Speed (m/s)</span>
        <input
          id="wind-speed"
          inputMode="decimal"
          value={speed}
          onChange={(event) => setSpeed(event.target.value)}
        />
      </label>
      <fieldset className="annotation-severity">
        <legend>Blowing from</legend>
        {DIRECTIONS.map(([label, deg]) => (
          <button
            key={label}
            type="button"
            className="filter-chip"
            aria-pressed={fromDeg === deg}
            onClick={() => setFromDeg(deg)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      {error && (
        <p className="annotation-error" role="alert">
          {error}
        </p>
      )}
      <div className="person-card-actions">
        <button type="submit" className="button button-primary">
          Set wind
        </button>
        <button type="button" className="button button-secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
