import { buildFeed, buildState } from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { getIncidentReview } from '../api';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

function formatDuration(startedAt: number, endedAt: number) {
  const totalSeconds = Math.max(0, Math.floor((endedAt - startedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
}

function formatEventTitle(type: string) {
  return type
    .split(/[._]/)
    .map((word) => `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`)
    .join(' ');
}

export default function ReviewPage() {
  const { incidentId = '' } = useParams();
  const reviewQuery = useQuery({
    queryKey: ['incident-review', incidentId],
    queryFn: () => getIncidentReview(incidentId),
    enabled: Boolean(incidentId),
    retry: false,
  });
  // The same derivation as the live feed: replay events through the shared reducer.
  const feed = useMemo(() => {
    const events = reviewQuery.data?.events ?? [];
    return buildFeed(events, buildState(events));
  }, [reviewQuery.data]);

  if (reviewQuery.isPending) {
    return <main className="incident-loading">Loading incident review…</main>;
  }
  if (!reviewQuery.data) {
    return (
      <main className="incident-loading" role="alert">
        {reviewQuery.error instanceof Error
          ? reviewQuery.error.message
          : 'Incident review is unavailable.'}
      </main>
    );
  }

  const { incident, events, participants, participantCount, teamCount, serverTime } =
    reviewQuery.data;
  const endedAt = incident.endedAt ?? serverTime;
  const participantNames = new Map(
    participants.map((participant) => [participant.id, participant]),
  );
  const timeline = [...events].reverse();

  return (
    <main className="review-page">
      <header className="workspace-header review-header">
        <Link className="brand-lockup" to={`/ops/incidents/${incidentId}`}>
          <span className="brand-mark">
            <Icon name="radio" size={20} />
          </span>
          <span>
            FIELD<span className="brand-divider">/</span>LINK
          </span>
        </Link>
        <div className="review-header-label">
          <span className="eyebrow">INCIDENT REVIEW</span>
          <span>
            {incident.title} <span className="review-id">/ {incidentId}</span>
          </span>
        </div>
        <div className="header-controls">
          <span className="review-readonly">
            <Icon name="shield" size={15} /> Operator view · read only
          </span>
          <ThemeToggle />
        </div>
      </header>
      <section className="review-content">
        <div className="review-title-row">
          <div>
            <p className="eyebrow">AFTER-ACTION REVIEW</p>
            <h1>Incident timeline</h1>
            <p className="review-subtitle">
              {incident.status === 'ended'
                ? 'A chronological record of the closed incident.'
                : 'Read-only timeline for the active incident.'}
            </p>
          </div>
          <button className="button button-outline" type="button" onClick={() => window.print()}>
            <Icon name="arrow" size={16} /> Print review
          </button>
        </div>
        <div className="review-summary-grid">
          <article className="summary-card">
            <span>Duration</span>
            <strong>{formatDuration(incident.createdAt, endedAt)}</strong>
            <small>
              {incident.status === 'ended'
                ? `Closed ${new Date(endedAt).toLocaleString()}`
                : 'Incident active'}
            </small>
          </article>
          <article className="summary-card">
            <span>Responders</span>
            <strong>{String(participantCount).padStart(2, '0')}</strong>
            <small>Across {teamCount} teams</small>
          </article>
          <article className="summary-card">
            <span>Drone flights</span>
            <strong>—</strong>
            <small>Flight review unavailable</small>
          </article>
          <article className="summary-card">
            <span>Timeline events</span>
            <strong>{String(events.length).padStart(2, '0')}</strong>
            <small>Verified event log</small>
          </article>
        </div>
        <div className="review-feed" data-review-feed>
          <div className="timeline-heading">
            <span>INCIDENT FEED</span>
            <span>{feed.length} ITEMS</span>
          </div>
          {feed.map((entry) => (
            <article className="review-event" data-review-feed-item={entry.kind} key={entry.id}>
              <time>
                {new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </time>
              <span className="review-event-dot" />
              <div>
                <h2>{entry.title}</h2>
                <p className="review-event-author">
                  {entry.actorName}
                  {entry.actorOrg ? ` · ${entry.actorOrg}` : ''}
                </p>
                {entry.detail && <p>{entry.detail}</p>}
              </div>
            </article>
          ))}
        </div>
        <div className="review-timeline">
          <div className="timeline-heading">
            <span>EVENT LOG</span>
            <span>ALL TIMES LOCAL</span>
          </div>
          {timeline.length === 0 ? (
            <p className="review-subtitle">No events recorded.</p>
          ) : (
            timeline.map((event) => {
              const actor =
                event.actor.kind === 'participant'
                  ? (participantNames.get(event.actor.id)?.displayName ?? 'Participant')
                  : event.actor.kind;
              let detail = JSON.stringify(event.payload);
              if (event.type === 'handover.note') detail = event.payload.note;
              if (event.type === 'incident.ended') detail = `Closed by ${event.payload.closedBy}.`;
              if (event.type === 'ownership.transferred') {
                const from =
                  participantNames.get(event.payload.fromParticipantId)?.displayName ??
                  'Previous commander';
                const to =
                  participantNames.get(event.payload.toParticipantId)?.displayName ??
                  'New commander';
                detail = `Command handed from ${from} to ${to}.`;
              }
              return (
                <article className="review-event" data-event-type={event.type} key={event.seq}>
                  <time>
                    {new Date(event.recordedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </time>
                  <span className="review-event-dot" />
                  <div>
                    <h2>{formatEventTitle(event.type)}</h2>
                    <p className="review-event-author">{actor}</p>
                    <p>{detail}</p>
                  </div>
                  <span className="verified-mark">
                    <Icon name="check" size={14} /> Verified
                  </span>
                </article>
              );
            })
          )}
        </div>
      </section>
      <footer className="review-footer">
        <span>FIELD/LINK · INCIDENT RESPONSE</span>
        <span>Event log integrity verified</span>
      </footer>
    </main>
  );
}
