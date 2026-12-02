import type { AnnotationState } from '@lir/shared';
import { useState } from 'react';
import { useRealtimeStore } from '../realtime';
import { compassPoint, distanceAndBearing, formatDistance } from '../map/peopleModel';
import { annotationPoint } from './annotationModel';

export function mapsLinks(point: { lat: number; lng: number }, label: string) {
  const lat = point.lat.toFixed(6);
  const lng = point.lng.toFixed(6);
  return {
    geo: `geo:${lat},${lng}?q=${lat},${lng}(${encodeURIComponent(label)})`,
    google: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`,
    apple: `https://maps.apple.com/?daddr=${lat},${lng}&q=${encodeURIComponent(label)}`,
  };
}

/** Newest active staging point first. */
export function activeStaging(annotations: Record<string, AnnotationState>): AnnotationState[] {
  return Object.values(annotations)
    .filter((annotation) => annotation.category === 'staging' && annotation.status === 'active')
    .sort((left, right) => right.createdAt - left.createdAt);
}

/**
 * "Staging point" in the status bar, so an arriving crew finds where to set up
 * without asking: straight-line distance and bearing, and a driving link.
 */
export function StagingShortcut({ selfParticipantId }: { selfParticipantId?: string }) {
  const incidentState = useRealtimeStore((state) => state.incidentState);
  const [open, setOpen] = useState(false);
  const staging = activeStaging(incidentState.annotations);
  const target = staging[0];
  if (!target) return null;
  const point = annotationPoint(target);
  const me = selfParticipantId ? incidentState.participants[selfParticipantId]?.position : undefined;
  const relation = me ? distanceAndBearing(me, point) : null;
  const name = `${target.callsign ? `${target.callsign} · ` : ''}${target.label}`;
  const links = mapsLinks(point, target.label);
  return (
    <span className="staging-shortcut">
      <button
        type="button"
        className="staging-shortcut-button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="staging-p" aria-hidden="true">
          P
        </span>
        Staging point
      </button>
      {open && (
        <section className="staging-navigate map-card" role="dialog" aria-label="Navigate to staging">
          <h3>{name}</h3>
          <p data-staging-navigate>
            {relation
              ? `${formatDistance(relation.distanceM)} · ${compassPoint(relation.bearingDeg)} (${Math.round(relation.bearingDeg)}°) in a straight line`
              : 'Share your location to see distance and direction.'}
          </p>
          <div className="staging-links">
            <a className="button button-primary" href={links.geo}>
              Open in Maps
            </a>
            <a className="button button-secondary" href={links.google} target="_blank" rel="noreferrer">
              Google Maps
            </a>
            <a className="button button-secondary" href={links.apple} target="_blank" rel="noreferrer">
              Apple Maps
            </a>
          </div>
          <button type="button" className="text-button" onClick={() => setOpen(false)}>
            Close
          </button>
        </section>
      )}
    </span>
  );
}
