import type { DroneDetectionState, LatLng } from '@lir/shared';
import type { SiteFeature } from '../api';
import type { LeavingNotice } from './leavingNotice';
import { lookingAtPlace } from './liveViewModel';

export function LiveViewActions({
  left,
  pick,
  features,
  selected,
  selectedText,
  directions,
  fullscreen,
  droneId,
  onMarkPlace,
  onShare,
  onSendToParamedics,
  onDirections,
  onClose,
}: {
  left?: LeavingNotice;
  pick: LatLng | null;
  features: readonly SiteFeature[];
  selected?: DroneDetectionState;
  selectedText: string | null;
  directions: string | null;
  fullscreen: boolean;
  droneId: string;
  onMarkPlace?: (input: { lat: number; lng: number; label: string }) => void;
  onShare: () => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
  onDirections: () => void;
  onClose: () => void;
}) {
  return (
    <>
      {left && (
        <p className="drone-left-banner" role="status">
          {left.text}
          {left.suggestion ? `. ${left.suggestion}` : ''}
        </p>
      )}
      {pick && (
        <div className="live-view-actions">
          <button
            type="button"
            onClick={() =>
              onMarkPlace?.({
                lat: pick.lat,
                lng: pick.lng,
                label: lookingAtPlace(features, pick.lat, pick.lng) ?? 'Marked from the live view',
              })
            }
          >
            Mark this place
          </button>
          <button type="button" onClick={onShare}>
            Share this view
          </button>
        </div>
      )}
      {selected && selectedText && (
        <div className="live-view-actions" role="group" aria-label={selectedText}>
          <p>{selectedText}</p>
          <button
            type="button"
            onClick={() =>
              onSendToParamedics?.({
                body: selectedText,
                lat: selected.lat,
                lng: selected.lng,
                droneId,
              })
            }
          >
            Send to Paramedics
          </button>
          <button type="button" onClick={onDirections}>
            Directions from gate
          </button>
          {directions && <p className="live-directions">{directions}</p>}
        </div>
      )}
      {fullscreen && (
        <button type="button" className="live-fullscreen-close" onClick={onClose}>
          Close
        </button>
      )}
    </>
  );
}
