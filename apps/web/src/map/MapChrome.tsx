import type { LatLng } from '@lir/shared';
import { MAP_CONTEXT_ACTIONS } from './contextActions';
import { MAP_LAYER_IDS, MAP_LAYER_LABELS, type MapLayerId, type MapPrefs } from './layerPrefs';

export function MapChrome({
  prefs,
  onChange,
  menuOpen,
  onToggleMenu,
  followHeading,
  onToggleFollow,
  onRecentre,
  contextMenu,
  onContextAction,
  onCloseContext,
  seen,
  onCloseSeen,
  siteName,
  siteError,
  selectedPin,
  onSendPin,
  onDirections,
  directions,
}: {
  prefs: MapPrefs;
  onChange: (prefs: MapPrefs) => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
  followHeading: boolean;
  onToggleFollow: () => void;
  onRecentre: () => void;
  contextMenu: { x: number; y: number } | null;
  onContextAction: (id: (typeof MAP_CONTEXT_ACTIONS)[number]['id']) => void;
  onCloseContext: () => void;
  seen: { x: number; y: number; label: string } | null;
  onCloseSeen: () => void;
  siteName?: string;
  siteError?: string;
  selectedPin: { label: string } | null;
  onSendPin: () => void;
  onDirections: () => void;
  directions: string | null;
}) {
  return (
    <>
      <div className="map-tool-stack">
        <button type="button" className="map-tool" aria-expanded={menuOpen} onClick={onToggleMenu}>
          Layers
        </button>
        <button type="button" className="map-tool" onClick={onRecentre}>
          Recentre
        </button>
        <button
          type="button"
          className="map-tool"
          aria-pressed={followHeading}
          onClick={onToggleFollow}
        >
          {followHeading ? 'North up' : 'Follow heading'}
        </button>
      </div>
      {menuOpen && (
        <div className="map-layer-menu" role="dialog" aria-label="Map layers">
          <fieldset>
            <legend>Base map</legend>
            <label>
              <input
                type="radio"
                name="map-base"
                checked={prefs.base === 'streets'}
                onChange={() => onChange({ ...prefs, base: 'streets' })}
              />
              Streets
            </label>
            <label>
              <input
                type="radio"
                name="map-base"
                checked={prefs.base === 'satellite'}
                onChange={() => onChange({ ...prefs, base: 'satellite' })}
              />
              Satellite
            </label>
          </fieldset>
          <fieldset>
            <legend>Layers</legend>
            {MAP_LAYER_IDS.map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={prefs.layers[id]}
                  onChange={() => onChange(toggleLayer(prefs, id))}
                />
                {MAP_LAYER_LABELS[id]}
              </label>
            ))}
          </fieldset>
        </div>
      )}
      {siteName && <p className="map-site-chip">Shared site layer · {siteName}</p>}
      {siteError && (
        <p className="map-site-error" role="alert">
          Could not load the shared site layer: {siteError}
        </p>
      )}
      {contextMenu && (
        <div
          className="map-context-menu"
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {MAP_CONTEXT_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              onClick={() => onContextAction(action.id)}
            >
              {action.label}
            </button>
          ))}
          <button type="button" onClick={onCloseContext}>
            Close
          </button>
        </div>
      )}
      {seen && (
        <div className="map-seen-popup" role="status" style={{ left: seen.x, top: seen.y }}>
          <p>{seen.label}</p>
          <button type="button" onClick={onCloseSeen}>
            Close
          </button>
        </div>
      )}
      {selectedPin && (
        <div className="map-seen-popup detection-popup" role="group" aria-label={selectedPin.label}>
          <p>{selectedPin.label}</p>
          <button type="button" onClick={onSendPin}>
            Send to Paramedics
          </button>
          <button type="button" onClick={onDirections}>
            Directions from gate
          </button>
          {directions && <p className="live-directions">{directions}</p>}
        </div>
      )}
    </>
  );
}

export type ContextPoint = LatLng;

function toggleLayer(prefs: MapPrefs, id: MapLayerId): MapPrefs {
  return { ...prefs, layers: { ...prefs.layers, [id]: !prefs.layers[id] } };
}
