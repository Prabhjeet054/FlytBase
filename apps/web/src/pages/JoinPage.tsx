import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ApiError,
  getIncidentSessionToken,
  getLastIncidentSessionToken,
  joinIncident,
  previewIncidentJoin,
  storeParticipantSessionToken,
} from '../api';
import { Icon, type IconName } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';

const organizations = ['Fire', 'Police', 'Paramedics', 'Utility', 'Site staff', 'Management'];
const typeIcons: Record<string, IconName> = {
  fire: 'alert',
  search: 'target',
  security: 'shield',
  structural: 'layers',
  flood: 'activity',
  other: 'radio',
};

function savedValue(key: string) {
  return window.localStorage.getItem(key) ?? '';
}

export function JoinPage() {
  const { token } = useParams();
  const [name, setName] = useState(() => savedValue('join-name'));
  const [organization, setOrganization] = useState(() => savedValue('join-organization'));
  const [selectedOrganization, setSelectedOrganization] = useState(() => {
    const savedOrganization = savedValue('join-organization');
    return organizations.includes(savedOrganization) ? savedOrganization : 'Other';
  });
  const [team, setTeam] = useState('');
  const [phone, setPhone] = useState(() => savedValue('join-phone'));
  const [role, setRole] = useState<'field' | 'remote'>('field');
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const codeEntry = !token;
  const navigationStartedAt = useRef(performance.now());
  const previewInput = token ? { token } : code.length === 6 ? { code } : undefined;
  const previewQuery = useQuery({
    queryKey: ['join-preview', token ?? code],
    queryFn: () => previewIncidentJoin(previewInput!, getLastIncidentSessionToken()),
    enabled: Boolean(previewInput),
    retry: false,
  });
  const joinMutation = useMutation({
    mutationFn: () => {
      if (!previewQuery.data) throw new Error('Enter a valid incident invite first.');
      const incidentId = previewQuery.data.incident.id;
      const sessionToken = getIncidentSessionToken(incidentId) ?? getLastIncidentSessionToken();
      const isTouchDevice =
        navigator.maxTouchPoints > 0 && !window.matchMedia('(min-width: 1024px)').matches;
      window.localStorage.setItem('join-name', name.trim());
      window.localStorage.setItem('join-organization', organization.trim());
      window.localStorage.setItem('join-phone', phone.trim());
      return joinIncident(
        {
          ...(codeEntry ? { code: code.trim().toUpperCase() } : { token }),
          displayName: name.trim(),
          organization: organization.trim() || undefined,
          role,
          team: team.trim() || undefined,
          deviceKind: isTouchDevice ? 'phone' : 'desktop',
          ...(phone.trim() ? { phone: phone.trim() } : {}),
        },
        sessionToken,
      );
    },
    onSuccess: ({ incident, sessionToken, rejoined }) => {
      storeParticipantSessionToken(incident.id, sessionToken);
      if (!rejoined) {
        window.sessionStorage.setItem(
          `incident-join-start:${incident.id}`,
          String(navigationStartedAt.current),
        );
      }
      navigate(`/i/${incident.id}`);
    },
  });

  function chooseOrganization(value: string) {
    setSelectedOrganization(value);
    setOrganization(value === 'Other' ? '' : value);
  }

  function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || !previewQuery.data || joinMutation.isPending) return;
    joinMutation.mutate();
  }

  const preview = previewQuery.data;
  const incidentClosed =
    previewQuery.error instanceof ApiError &&
    previewQuery.error.status === 410 &&
    previewQuery.error.message.includes('incident is no longer active');
  const typeIcon = preview ? (typeIcons[preview.incident.type] ?? 'radio') : 'radio';

  if (incidentClosed) {
    return (
      <main className="incident-closed-screen" role="alert">
        <div className="incident-closed-card">
          <span className="incident-closed-icon">
            <Icon name="close" size={24} />
          </span>
          <h1>Incident closed</h1>
          <p>This incident is no longer active. This invite cannot be used to join.</p>
        </div>
      </main>
    );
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
            <Icon name={typeIcon} size={20} />
          </span>
          <span className="eyebrow">{codeEntry ? 'JOIN WITH A RADIO CODE' : 'YOU’RE INVITED'}</span>
        </div>
        {preview ? (
          <div className="join-incident-summary">
            <h1>{preview.incident.title}</h1>
            <p>
              {preview.incident.type} · Invited by {preview.inviterOrganization}
            </p>
          </div>
        ) : (
          <>
            <h1>{codeEntry ? 'Enter your join code' : 'Join the incident'}</h1>
            <p className="join-description">
              {codeEntry
                ? 'Enter the six-character code shared by your incident commander.'
                : 'Loading incident details…'}
            </p>
          </>
        )}
        <form className="join-form" onSubmit={handleJoin}>
          {codeEntry && (
            <div className="join-code-field">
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
              {previewQuery.error && (
                <p className="form-error" role="alert">
                  {previewQuery.error.message}
                </p>
              )}
            </div>
          )}
          <label htmlFor="responder-name">Your name</label>
          <input
            id="responder-name"
            autoComplete="name"
            autoFocus
            placeholder="e.g. Medic 2"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
          <fieldset className="join-organization-field">
            <legend>Organisation</legend>
            <div className="join-organization-chips" aria-label="Organisation choices">
              {organizations.map((item) => (
                <button
                  type="button"
                  className={selectedOrganization === item ? 'selected' : ''}
                  aria-pressed={selectedOrganization === item}
                  key={item}
                  onClick={() => chooseOrganization(item)}
                >
                  {item}
                </button>
              ))}
              <button
                type="button"
                className={selectedOrganization === 'Other' ? 'selected' : ''}
                aria-pressed={selectedOrganization === 'Other'}
                onClick={() => chooseOrganization('Other')}
              >
                Other
              </button>
            </div>
            <label className="sr-only" htmlFor="responder-organization">
              Organisation name
            </label>
            <input
              id="responder-organization"
              autoComplete="organization"
              placeholder="Or enter your organisation"
              value={organization}
              onChange={(event) => {
                setOrganization(event.target.value);
                setSelectedOrganization(
                  organizations.includes(event.target.value) ? event.target.value : 'Other',
                );
              }}
            />
          </fieldset>
          <fieldset className="join-role-field">
            <legend>How are you working?</legend>
            <div className="join-role-options">
              <button
                type="button"
                className={role === 'field' ? 'selected' : ''}
                aria-pressed={role === 'field'}
                onClick={() => setRole('field')}
              >
                <Icon name="navigation" size={20} />
                <span>On scene (phone)</span>
              </button>
              <button
                type="button"
                className={role === 'remote' ? 'selected' : ''}
                aria-pressed={role === 'remote'}
                onClick={() => setRole('remote')}
              >
                <Icon name="radio" size={20} />
                <span>Remote (command post / HQ)</span>
              </button>
            </div>
          </fieldset>
          <label htmlFor="responder-team">Team / Crew (optional)</label>
          <input
            id="responder-team"
            autoComplete="organization-title"
            placeholder="e.g. Engine 2"
            value={team}
            onChange={(event) => setTeam(event.target.value)}
          />
          <label htmlFor="responder-phone">Phone number (optional, so command can call you)</label>
          <input
            id="responder-phone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            placeholder="e.g. +1 555 0100"
            pattern="\+?[0-9][0-9 ()\-]{4,23}"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
          {(joinMutation.error || (token && previewQuery.error)) && (
            <p className="form-error" role="alert">
              {(joinMutation.error ?? previewQuery.error)?.message}
            </p>
          )}
          <button
            type="submit"
            className="button button-primary button-large"
            disabled={!preview || !name.trim() || joinMutation.isPending}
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
