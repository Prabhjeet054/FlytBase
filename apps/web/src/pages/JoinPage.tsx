import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { FreshnessBadge } from '../components/FreshnessBadge';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

export function JoinPage() {
  const { token = 'invite' } = useParams();
  const [name, setName] = useState('');
  const navigate = useNavigate();

  function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    navigate(`/i/${encodeURIComponent(token)}`);
  }

  return (
    <main className="join-page">
      <header className="simple-header">
        <Link className="brand-lockup" to="/">
          <span className="brand-mark">
            <Icon name="radio" size={21} />
          </span>
          <span>
            FIELD<span className="brand-divider">/</span>LINK
          </span>
        </Link>
        <ThemeToggle />
      </header>
      <section className="join-card">
        <div className="join-status">
          <span className="join-status-icon">
            <Icon name="radio" size={20} />
          </span>
          <span className="eyebrow">YOU’RE INVITED TO JOIN</span>
        </div>
        <h1>
          North Ridge
          <br />
          Search &amp; Rescue
        </h1>
        <div className="join-meta">
          <span>
            <Icon name="mapPin" size={15} /> North Ridge sector
          </span>
          <span>
            <Icon name="clock" size={15} /> Active · 42 min
          </span>
        </div>
        <div className="join-live-row">
          <span className="join-live-copy">
            <span className="live-dot" /> Incident is active
          </span>
          <FreshnessBadge state="live" />
        </div>
        <form className="join-form" onSubmit={handleJoin}>
          <label htmlFor="responder-name">Your name or callsign</label>
          <input
            id="responder-name"
            autoComplete="name"
            placeholder="e.g. Medic 2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
          <button type="submit" className="button button-primary button-large">
            Join incident <Icon name="arrow" size={17} />
          </button>
        </form>
        <div className="no-install-note join-install-note">
          <Icon name="check" size={16} />
          <span>Nothing to install. Opens securely in your browser.</span>
        </div>
      </section>
      <p className="join-footer">
        Shared with your response team · Your access ends when the incident closes.
      </p>
    </main>
  );
}
