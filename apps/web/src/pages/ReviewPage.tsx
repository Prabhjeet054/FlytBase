import { Link, useParams } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

export default function ReviewPage() {
  const { incidentId = 'north-ridge-042' } = useParams();

  return (
    <main className="review-page">
      <header className="workspace-header review-header">
        <Link className="brand-lockup" to="/ops/incidents/north-ridge-042">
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
            North Ridge Search &amp; Rescue <span className="review-id">/ {incidentId}</span>
          </span>
        </div>
        <div className="header-controls">
          <span className="review-readonly">
            <Icon name="shield" size={15} /> Operator view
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
              A chronological record of the shared incident picture.
            </p>
          </div>
          <button className="button button-outline" type="button" onClick={() => window.print()}>
            <Icon name="arrow" size={16} /> Print review
          </button>
        </div>
        <div className="review-summary-grid">
          <article className="summary-card">
            <span>Duration</span>
            <strong>01h 18m</strong>
            <small>Closed 14:26 local</small>
          </article>
          <article className="summary-card">
            <span>Responders</span>
            <strong>08</strong>
            <small>Across 3 teams</small>
          </article>
          <article className="summary-card">
            <span>Drone flights</span>
            <strong>02</strong>
            <small>Both returned safely</small>
          </article>
          <article className="summary-card">
            <span>Timeline events</span>
            <strong>36</strong>
            <small>Verified event log</small>
          </article>
        </div>
        <div className="review-timeline">
          <div className="timeline-heading">
            <span>EVENT LOG</span>
            <span>ALL TIMES LOCAL</span>
          </div>
          {[
            [
              '14:26:09',
              'Incident closed',
              'Operator · A. Morgan',
              'The search sector was cleared and all teams checked in.',
            ],
            [
              '14:12:34',
              'Team Alpha checked in',
              'R. Chen · Field team',
              'All members accounted for at the west trailhead.',
            ],
            [
              '13:48:02',
              'Search area updated',
              'Operator · A. Morgan',
              'Sector 03 boundary adjusted after visual confirmation.',
            ],
            [
              '13:31:18',
              'Drone 02 shared a live view',
              'UAV 02 · North ridge',
              'Live imagery available to incident participants.',
            ],
            [
              '13:08:45',
              'Incident opened',
              'Operator · A. Morgan',
              'North Ridge Search & Rescue · North Ridge sector.',
            ],
          ].map(([time, title, author, detail]) => (
            <article className="review-event" key={time}>
              <time>{time}</time>
              <span className="review-event-dot" />
              <div>
                <h2>{title}</h2>
                <p className="review-event-author">{author}</p>
                <p>{detail}</p>
              </div>
              <span className="verified-mark">
                <Icon name="check" size={14} /> Verified
              </span>
            </article>
          ))}
        </div>
      </section>
      <footer className="review-footer">
        <span>FIELD/LINK · INCIDENT RESPONSE</span>
        <span>Event log integrity verified</span>
      </footer>
    </main>
  );
}
