import { lazy, Suspense, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  ApiError,
  createOperatorIncident,
  getOperatorIncidents,
  getSites,
  loginOperator,
  storeIncidentSessionToken,
  type LatLng,
} from '../api';
import { Icon, type IconName } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';
import { useUiStore } from '../stores/ui';

const MapCanvas = lazy(() => import('../components/MapCanvas'));

const incidentTypes: Array<{ value: string; label: string; icon: IconName }> = [
  { value: 'fire', label: 'Fire', icon: 'alert' },
  { value: 'search', label: 'Search', icon: 'search' },
  { value: 'security', label: 'Security', icon: 'shield' },
  { value: 'structural', label: 'Structural', icon: 'layers' },
  { value: 'flood', label: 'Flood', icon: 'activity' },
  { value: 'other', label: 'Other', icon: 'target' },
];

const defaultLocation: LatLng = { lat: 37.4, lng: -121.9 };

export function OperatorPage() {
  const [passcode, setPasscode] = useState('');
  const incidentsQuery = useQuery({
    queryKey: ['ops', 'incidents'],
    queryFn: getOperatorIncidents,
    retry: false,
  });
  const sitesQuery = useQuery({
    queryKey: ['sites'],
    queryFn: getSites,
    enabled: incidentsQuery.isSuccess,
    staleTime: 60_000,
  });
  const queryClient = useQueryClient();
  const unlockOperator = useUiStore((state) => state.unlockOperator);

  const loginMutation = useMutation({
    mutationFn: loginOperator,
    onSuccess: async () => {
      unlockOperator();
      await queryClient.invalidateQueries({ queryKey: ['ops', 'incidents'] });
    },
  });

  if (incidentsQuery.isPending) {
    return (
      <main className="operator-console-page" aria-busy="true">
        <p className="operator-loading">Checking operator session…</p>
      </main>
    );
  }

  if (!incidentsQuery.isSuccess) {
    return (
      <main className="gate-page">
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
        <section className="gate-card">
          <div className="gate-icon">
            <Icon name="lock" size={22} />
          </div>
          <p className="eyebrow">OPERATOR ACCESS</p>
          <h1>Enter your passcode</h1>
          <p className="gate-description">
            Sign in to manage incidents for your response organization.
          </p>
          <form
            className="passcode-form"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              loginMutation.mutate(passcode);
            }}
          >
            <label htmlFor="passcode">Operator passcode</label>
            <input
              id="passcode"
              autoComplete="current-password"
              inputMode="text"
              placeholder="Enter passcode"
              type="password"
              value={passcode}
              onChange={(event) => setPasscode(event.target.value)}
              required
            />
            <button
              className="button button-primary button-large"
              type="submit"
              disabled={loginMutation.isPending}
            >
              {loginMutation.isPending ? 'Signing in…' : 'Continue'}
              <Icon name="arrow" size={17} />
            </button>
            {loginMutation.error && (
              <p className="form-error" role="alert">
                {loginMutation.error.message}
              </p>
            )}
            {incidentsQuery.error &&
              !(
                incidentsQuery.error instanceof ApiError && incidentsQuery.error.status === 401
              ) && (
                <p className="form-error" role="alert">
                  {incidentsQuery.error.message}
                </p>
              )}
          </form>
          <div className="gate-note">
            <Icon name="shield" size={16} />
            <span>Operators are authenticated organization members.</span>
          </div>
        </section>
      </main>
    );
  }

  return (
    <OperatorConsole
      incidents={incidentsQuery.data.incidents}
      displayName={incidentsQuery.data.operator.displayName}
      sites={sitesQuery.data?.sites ?? []}
      sitesError={sitesQuery.error?.message}
    />
  );
}

function OperatorConsole({
  incidents,
  displayName,
  sites,
  sitesError,
}: {
  incidents: Awaited<ReturnType<typeof getOperatorIncidents>>['incidents'];
  displayName: string;
  sites: Awaited<ReturnType<typeof getSites>>['sites'];
  sitesError?: string;
}) {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [type, setType] = useState('search');
  const [siteId, setSiteId] = useState('');
  const [location, setLocation] = useState(defaultLocation);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const createMutation = useMutation({
    mutationFn: createOperatorIncident,
    onSuccess: async ({ incident, ownerSessionToken }) => {
      storeIncidentSessionToken(incident.id, ownerSessionToken);
      await queryClient.invalidateQueries({ queryKey: ['ops', 'incidents'] });
      navigate(`/ops/incidents/${incident.id}`);
    },
  });

  function chooseSite(nextSiteId: string) {
    setSiteId(nextSiteId);
    const site = sites.find((item) => item.id === nextSiteId);
    if (site) setLocation(site.center);
  }

  function submitIncident(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    createMutation.mutate({
      title: title.trim(),
      type,
      location,
      ...(siteId ? { siteId } : {}),
    });
  }

  const activeIncidents = incidents.filter((incident) => incident.status === 'active');
  const endedIncidents = incidents.filter((incident) => incident.status === 'ended');

  return (
    <main className="operator-console-page">
      <header className="operator-console-header">
        <Link className="brand-lockup" to="/">
          <span className="brand-mark">
            <Icon name="radio" size={21} />
          </span>
          <span>
            FIELD<span className="brand-divider">/</span>LINK
          </span>
        </Link>
        <div className="operator-console-header-actions">
          <span className="operator-identity">
            <Icon name="shield" size={15} /> {displayName} · Cockpit
          </span>
          <ThemeToggle />
          <button
            className="button button-primary"
            type="button"
            onClick={() => setCreating((current) => !current)}
          >
            <Icon name={creating ? 'close' : 'target'} size={17} />
            {creating ? 'Cancel' : 'Start incident'}
          </button>
        </div>
      </header>
      <div className="operator-console-content">
        <section className="operator-console-intro">
          <p className="eyebrow">OPERATIONS</p>
          <h1>Operator console</h1>
          <p>Start and coordinate incidents for your organization.</p>
        </section>

        {creating && (
          <form className="incident-create-card" onSubmit={submitIncident}>
            <div className="incident-create-heading">
              <div>
                <p className="eyebrow">NEW RESPONSE</p>
                <h2>Start an incident</h2>
              </div>
              <span className="incident-create-step">1 / 1</span>
            </div>
            <label className="field-label" htmlFor="incident-title">
              Incident title
            </label>
            <input
              id="incident-title"
              className="operator-input"
              maxLength={120}
              placeholder="e.g. North Ridge search"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
            />
            <fieldset className="incident-type-field">
              <legend className="field-label">Incident type</legend>
              <div className="incident-type-options">
                {incidentTypes.map((incidentType) => (
                  <button
                    className={`incident-type-option ${type === incidentType.value ? 'selected' : ''}`}
                    key={incidentType.value}
                    type="button"
                    aria-pressed={type === incidentType.value}
                    onClick={() => setType(incidentType.value)}
                  >
                    <Icon name={incidentType.icon} size={19} />
                    <span>{incidentType.label}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="field-label" htmlFor="incident-site">
              Reference site <span>Optional</span>
            </label>
            <select
              id="incident-site"
              className="operator-input"
              value={siteId}
              onChange={(event) => chooseSite(event.target.value)}
            >
              <option value="">No reference site</option>
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
            {sitesError && (
              <p className="form-error" role="alert">
                {sitesError}
              </p>
            )}
            <div className="incident-location-heading">
              <div>
                <span className="field-label">Incident location</span>
                <p>Tap the map to place or move the incident marker.</p>
              </div>
              <output>
                {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
              </output>
            </div>
            <div className="incident-location-map">
              <Suspense fallback={<div className="map-loading">Loading map…</div>}>
                <MapCanvas
                  siteId={siteId || undefined}
                  location={location}
                  interactive
                  onLocationChange={setLocation}
                />
              </Suspense>
            </div>
            {createMutation.error && (
              <p className="form-error" role="alert">
                {createMutation.error.message}
              </p>
            )}
            <button
              className="button button-primary button-large"
              type="submit"
              disabled={createMutation.isPending}
            >
              {createMutation.isPending ? 'Starting…' : 'Start incident'}
              <Icon name="arrow" size={17} />
            </button>
          </form>
        )}

        <div className="operator-incident-sections">
          <IncidentList title="Active incidents" incidents={activeIncidents} />
          <IncidentList title="Ended incidents" incidents={endedIncidents} />
        </div>
      </div>
    </main>
  );
}

function IncidentList({
  title,
  incidents,
}: {
  title: string;
  incidents: Awaited<ReturnType<typeof getOperatorIncidents>>['incidents'];
}) {
  return (
    <section className="operator-incident-list">
      <div className="operator-section-heading">
        <h2>{title}</h2>
        <span>{incidents.length}</span>
      </div>
      {incidents.length === 0 ? (
        <p className="operator-empty-state">No incidents to show.</p>
      ) : (
        <div className="operator-incident-cards">
          {incidents.map((incident) => (
            <Link
              className="operator-incident-card"
              key={incident.id}
              to={`/ops/incidents/${incident.id}`}
            >
              <span className={`operator-incident-status ${incident.status}`}>
                {incident.status === 'active' ? 'ACTIVE' : 'ENDED'}
              </span>
              <strong>{incident.title}</strong>
              <span>
                {incident.type} · {incident.siteId ?? 'No site'}
              </span>
              <time dateTime={new Date(incident.createdAt).toISOString()}>
                {new Date(incident.createdAt).toLocaleString()}
              </time>
              <Icon name="arrow" size={17} />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
