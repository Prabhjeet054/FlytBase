import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { joinIncident, storeIncidentSessionToken } from '../api';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

export function JoinPage() {
  const { token } = useParams();
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const codeEntry = !token;
  const joinMutation = useMutation({
    mutationFn: joinIncident,
    onSuccess: ({ incident, sessionToken }) => {
      storeIncidentSessionToken(incident.id, sessionToken);
      navigate(`/i/${incident.id}`);
    },
  });

  function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    joinMutation.mutate({
      ...(codeEntry ? { code: code.trim().toUpperCase() } : { token }),
      displayName: name.trim(),
      ...(organization.trim() ? { organization: organization.trim() } : {}),
    });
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
          <span className="eyebrow">{codeEntry ? 'JOIN WITH A RADIO CODE' : 'YOU’RE INVITED'}</span>
        </div>
        <h1>{codeEntry ? 'Enter your join code' : 'Join the incident'}</h1>
        <p className="join-description">
          {codeEntry
            ? 'Enter the six-character code shared by your incident commander.'
            : 'You have a secure link to join a response incident.'}
        </p>
        <form className="join-form" onSubmit={handleJoin}>
          {codeEntry && (
            <>
              <label htmlFor="join-code">6-character join code</label>
              <input
                id="join-code"
                autoCapitalize="characters"
                autoComplete="one-time-code"
                inputMode="text"
                maxLength={6}
                pattern="[A-HJ-NP-Z2-9a-hj-np-z]{6}"
                placeholder="e.g. 7K2M8Q"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                required
              />
            </>
          )}
          <label htmlFor="responder-name">Your name or callsign</label>
          <input
            id="responder-name"
            autoComplete="name"
            placeholder="e.g. Medic 2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
          <label htmlFor="responder-organization">Organization (optional)</label>
          <input
            id="responder-organization"
            autoComplete="organization"
            placeholder="e.g. Fire department"
            value={organization}
            onChange={(event) => setOrganization(event.target.value)}
          />
          {joinMutation.error && (
            <p className="form-error" role="alert">
              {joinMutation.error.message}
            </p>
          )}
          <button
            type="submit"
            className="button button-primary button-large"
            disabled={joinMutation.isPending}
          >
            {joinMutation.isPending ? 'Joining…' : 'Join incident'}
            <Icon name="arrow" size={17} />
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
