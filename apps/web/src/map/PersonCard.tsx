import { formatAgeWords } from '@lir/shared';
import { FreshnessBadge } from '../components/FreshnessBadge';
import { Icon } from '../components/Icon';
import {
  ORG_LABELS,
  clockTime,
  distanceAndBearing,
  formatDistance,
  orgColor,
  orgKey,
  personFreshness,
  type MapPerson,
} from './peopleModel';

function roleText(role: string): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

/** Everything about one person on the map, and what you can do about them. */
export function PersonCard({
  person,
  viewer,
  now,
  viewerConnected,
  seenBy,
  trailShown,
  onMessage,
  onAskDroneWatch,
  onRequestLiveView,
  onWatchLive,
  onToggleTrail,
  onClose,
}: {
  person: MapPerson;
  viewer: { lat: number; lng: number } | null;
  now: number;
  viewerConnected: boolean;
  seenBy: string[];
  trailShown: boolean;
  onMessage?: () => void;
  onAskDroneWatch?: () => void;
  onRequestLiveView?: () => void;
  onWatchLive?: () => void;
  onToggleTrail: () => void;
  onClose: () => void;
}) {
  const freshness = personFreshness(person, now, viewerConnected);
  const relation = viewer ? distanceAndBearing(viewer, person) : null;
  const org = orgKey(person.organization);
  return (
    <section
      className="person-card map-card"
      role="dialog"
      aria-label={`${person.displayName} details`}
      data-person-card={person.id}
    >
      <header className="person-card-head">
        <span className="person-card-dot" style={{ background: orgColor(person.organization) }} />
        <div>
          <h3>{person.displayName}</h3>
          <p>
            {person.organization || ORG_LABELS[org]} · {roleText(person.role)}
            {person.team ? ` · ${person.team}` : ''}
          </p>
        </div>
        <button type="button" className="icon-button" aria-label="Close person card" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <dl className="person-card-facts">
        <div>
          <dt>Position</dt>
          <dd data-position-age>
            <FreshnessBadge state={freshness.state} ageMs={freshness.ageMs} compact />{' '}
            {person.source === 'manual' ? 'set by hand ' : ''}
            {formatAgeWords(freshness.ageMs)} ago
            {person.accuracyM !== undefined ? ` · ±${Math.round(person.accuracyM)} m` : ''}
          </dd>
        </div>
        <div>
          <dt>From you</dt>
          <dd data-distance-bearing>
            {relation
              ? `${formatDistance(relation.distanceM)} · ${relation.compass} (${Math.round(relation.bearingDeg)}°)`
              : 'Your position is not shared'}
          </dd>
        </div>
        <div>
          <dt>Battery</dt>
          <dd>{person.battery !== undefined ? `${person.battery}%` : 'Unknown'}</dd>
        </div>
        <div>
          <dt>Connection</dt>
          <dd>
            {person.sourceConnected
              ? `Connected${person.networkType ? ` · ${person.networkType}` : ''}`
              : `Disconnected · last seen ${clockTime(person.lastSeenAt ?? person.capturedAt)}`}
          </dd>
        </div>
        <div>
          <dt>Drone view</dt>
          <dd data-seen-by>{seenBy.length > 0 ? `Seen by ${seenBy.join(', ')}` : 'No drone sees them now'}</dd>
        </div>
      </dl>
      <div className="person-card-actions">
        {onMessage && (
          <button type="button" className="button button-secondary" onClick={onMessage}>
            <Icon name="message" size={15} /> Message
          </button>
        )}
        {onWatchLive && (
          <button type="button" className="button button-primary" onClick={onWatchLive}>
            <Icon name="camera" size={15} /> Watch live view
          </button>
        )}
        {!onWatchLive && onRequestLiveView && (
          <button type="button" className="button button-secondary" onClick={onRequestLiveView}>
            <Icon name="camera" size={15} /> Can you show me?
          </button>
        )}
        {onAskDroneWatch && (
          <button type="button" className="button button-secondary" onClick={onAskDroneWatch}>
            <Icon name="drone" size={15} /> Ask drone to watch them
          </button>
        )}
        <button
          type="button"
          className="button button-secondary"
          aria-pressed={trailShown}
          onClick={onToggleTrail}
        >
          <Icon name="navigation" size={15} /> {trailShown ? 'Hide trail' : 'Show trail'}
        </button>
      </div>
    </section>
  );
}
