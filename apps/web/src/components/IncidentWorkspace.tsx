import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useParams } from 'react-router-dom';
import {
  ApiError,
  getIncidentSessionToken,
  getIncidentDrones,
  getIncidentState,
  getOperatorIncident,
  getParticipantIncident,
  recordParticipantJoinTime,
  reportParticipantPosition,
  type IncidentDrone,
  type IncidentStateParticipant,
} from '../api';
import { useLayoutMode } from '../hooks/useLayoutMode';
import { FreshnessBadge } from './FreshnessBadge';
import { Icon, type IconName } from './Icon';
import { IncidentStatusBar } from './IncidentStatusBar';
import { ThemeToggle } from './ThemeToggle';
import { useUiStore } from '../stores/ui';

const MapCanvas = lazy(() => import('./MapCanvas'));
const InvitePeopleSheet = lazy(() => import('./InvitePeopleSheet'));

type WorkspaceMode = 'operator' | 'participant';
type WorkspaceTab = 'Feed' | 'People' | 'Drones' | 'Messages';

const people = [
  {
    initials: 'AM',
    name: 'Alex Morgan',
    role: 'Incident lead',
    state: 'live' as const,
    color: 'violet',
  },
  {
    initials: 'RC',
    name: 'Riley Chen',
    role: 'Team Alpha · Field',
    state: 'live' as const,
    color: 'teal',
  },
  {
    initials: 'JM',
    name: 'Jordan Miles',
    role: 'Team Alpha · Field',
    state: 'delayed' as const,
    color: 'orange',
  },
  {
    initials: 'SK',
    name: 'Samira Khan',
    role: 'Team Bravo · Medic',
    state: 'live' as const,
    color: 'blue',
  },
];

const feedItems = [
  {
    time: '14:26',
    text: 'Search sector 03 updated',
    detail: 'Alex Morgan · Operator',
    icon: 'target' as const,
  },
  {
    time: '14:21',
    text: 'Team Alpha checked in',
    detail: 'Riley Chen · Field',
    icon: 'people' as const,
  },
  {
    time: '14:18',
    text: 'UAV 02 live view available',
    detail: 'North ridge · Drone',
    icon: 'drone' as const,
  },
  {
    time: '14:12',
    text: 'Medic team en route',
    detail: 'Samira Khan · Team Bravo',
    icon: 'navigation' as const,
  },
];

const messages = [
  {
    initials: 'RC',
    name: 'Riley Chen',
    time: '14:21',
    text: 'At the west trail split. Moving toward sector 03 now.',
    color: 'teal',
  },
  {
    initials: 'AM',
    name: 'Alex Morgan',
    time: '14:18',
    text: 'Copy. UAV 02 has eyes on the northern ridge.',
    color: 'violet',
  },
  {
    initials: 'SK',
    name: 'Samira Khan',
    time: '14:12',
    text: 'Medic team staged at the lower access road.',
    color: 'blue',
  },
];

const tabs: { name: WorkspaceTab; icon: IconName }[] = [
  { name: 'Feed', icon: 'activity' },
  { name: 'People', icon: 'people' },
  { name: 'Drones', icon: 'drone' },
  { name: 'Messages', icon: 'message' },
];

const coachSteps = [
  {
    title: 'Where you are',
    detail: 'Your map shows the shared incident site and responder locations.',
  },
  {
    title: 'How to share',
    detail: 'Use Share to send a message, photo, voice note, or place marker.',
  },
  {
    title: 'Read freshness',
    detail: 'Badges show whether updates are live, delayed, stale, or unavailable.',
  },
];

function ConnectionBanner() {
  return (
    <div className="connection-banner" role="status">
      <span className="connection-banner-mark">
        <Icon name="wifi" size={14} />
      </span>
      <span>
        <strong>Connection monitor</strong> · live network status will appear here
      </span>
      <FreshnessBadge state="live" />
    </div>
  );
}

function FullScreenAlert({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="urgent-overlay"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="urgent-title"
    >
      <div className="urgent-card">
        <div className="urgent-symbol">
          <Icon name="alert" size={30} />
        </div>
        <p className="eyebrow">URGENT MESSAGE · PREVIEW</p>
        <h2 id="urgent-title">All teams check in now</h2>
        <p>Operator Alex Morgan sent an urgent message to everyone on this incident.</p>
        <div className="urgent-time">
          <span className="live-dot" /> Just now · North Ridge Search &amp; Rescue
        </div>
        <button className="button button-light button-large" type="button" onClick={onClose}>
          Acknowledge <Icon name="check" size={18} />
        </button>
      </div>
    </div>
  );
}

function PeoplePanel({ participants }: { participants?: IncidentStateParticipant[] }) {
  const peopleRows =
    participants?.map((participant, index) => ({
      initials: participant.displayName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join(''),
      name: participant.displayName,
      role: `${participant.team ? `${participant.team} · ` : ''}${participant.organization} · ${participant.role}`,
      state: participant.position ? ('live' as const) : ('unavailable' as const),
      color: ['violet', 'teal', 'orange', 'blue'][index % 4],
      joinMs: participant.joinMs,
      positionSource: participant.position?.source,
    })) ?? people;
  return (
    <section className="panel-section people-panel">
      <div className="panel-section-heading">
        <div>
          <h2>People</h2>
          <span className="panel-subtitle">{peopleRows.length} responders</span>
        </div>
        <button className="icon-button" aria-label="Search people" type="button">
          <Icon name="search" size={17} />
        </button>
      </div>
      <div className="people-list">
        {peopleRows.map((person) => (
          <div className="person-row" key={person.name}>
            <span className={`avatar avatar-${person.color}`}>
              {person.initials}
              <i />
            </span>
            <span className="person-copy">
              <strong>{person.name}</strong>
              <small>
                {person.role}
                {'joinMs' in person && person.joinMs !== null
                  ? ` · Map in ${(person.joinMs / 1000).toFixed(1)}s`
                  : ''}
                {'positionSource' in person && person.positionSource === 'manual'
                  ? ' · Manual position'
                  : ''}
              </small>
            </span>
            <FreshnessBadge state={person.state} />
          </div>
        ))}
      </div>
      <button className="panel-action" type="button">
        <Icon name="people" size={15} /> View all responders <span>06</span>
      </button>
    </section>
  );
}

function DronesPanel({ drones }: { drones: IncidentDrone[] }) {
  return (
    <section className="panel-section drones-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Aircraft</h2>
          <span className="panel-subtitle">{drones.length} attached to this incident</span>
        </div>
        <span className="aircraft-count">
          <Icon name="drone" size={14} /> {String(drones.length).padStart(2, '0')}
        </span>
      </div>
      <div className="drone-list">
        {drones.length === 0 ? (
          <p className="panel-empty-state">No drones attached to this incident.</p>
        ) : (
          drones.map((drone) => (
            <div className="drone-row" key={drone.id}>
              <span className="drone-icon-box">
                <Icon name="drone" size={18} />
              </span>
              <span className="drone-copy">
                <strong>{drone.name}</strong>
                <small>
                  {drone.model} · {drone.status}
                </small>
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function FeedPanel() {
  return (
    <section className="panel-section feed-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Incident feed</h2>
          <span className="panel-subtitle">Latest updates</span>
        </div>
        <span className="feed-unread">2 NEW</span>
      </div>
      <div className="feed-list">
        {feedItems.map((item) => (
          <article className="feed-row" key={item.time}>
            <time>{item.time}</time>
            <span className="feed-icon">
              <Icon name={item.icon} size={15} />
            </span>
            <div>
              <strong>{item.text}</strong>
              <small>{item.detail}</small>
            </div>
          </article>
        ))}
      </div>
      <button className="panel-action" type="button">
        View full timeline <Icon name="arrow" size={15} />
      </button>
    </section>
  );
}

function MessagesPanel() {
  const addToast = useUiStore((state) => state.addToast);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    addToast('Message composer preview · incident messaging is not connected yet.', 'info');
  }

  return (
    <section className="panel-section messages-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Messages</h2>
          <span className="panel-subtitle">Incident channel</span>
        </div>
        <span className="message-online">● 6 online</span>
      </div>
      <div className="message-list">
        {messages.map((message) => (
          <article className="message-row" key={message.time}>
            <span className={`avatar avatar-small avatar-${message.color}`}>
              {message.initials}
            </span>
            <div className="message-body">
              <div className="message-meta">
                <strong>{message.name}</strong>
                <time>{message.time}</time>
              </div>
              <p>{message.text}</p>
            </div>
          </article>
        ))}
      </div>
      <form className="message-composer" onSubmit={handleSubmit}>
        <label className="sr-only" htmlFor="quick-message">
          Write a message
        </label>
        <input id="quick-message" placeholder="Message incident…" required />
        <button type="submit" className="send-button" aria-label="Send message">
          <Icon name="send" size={17} />
        </button>
      </form>
    </section>
  );
}

function MobileContent({
  tab,
  participants,
  drones,
}: {
  tab: WorkspaceTab;
  participants?: IncidentStateParticipant[];
  drones: IncidentDrone[];
}) {
  if (tab === 'People') return <PeoplePanel participants={participants} />;
  if (tab === 'Drones') return <DronesPanel drones={drones} />;
  if (tab === 'Messages') return <MessagesPanel />;
  return <FeedPanel />;
}

function ActionMenu({ onAction }: { onAction: (action: string) => void }) {
  const actions: { label: string; icon: IconName; action: string }[] = [
    { label: 'Share a photo', icon: 'camera', action: 'Photo sharing' },
    { label: 'Mark a place', icon: 'mapPin', action: 'Place marker' },
    { label: 'Send a message', icon: 'message', action: 'Message composer' },
    { label: 'Voice note', icon: 'mic', action: 'Voice note' },
  ];

  return (
    <div className="share-menu" aria-label="Share options">
      {actions.map((action) => (
        <button
          className="share-menu-item"
          key={action.action}
          type="button"
          onClick={() => onAction(action.action)}
        >
          <span>
            <Icon name={action.icon} size={18} />
          </span>
          {action.label}
        </button>
      ))}
    </div>
  );
}

function PanelDivider() {
  return <div className="panel-divider" />;
}

export function IncidentWorkspace({ mode }: { mode: WorkspaceMode }) {
  const layoutMode = useLayoutMode();
  const params = useParams();
  const incidentId = params.incidentId ?? params.id ?? '';
  const isOperator = mode === 'operator';
  const incidentSessionToken = getIncidentSessionToken(incidentId);
  const incidentQuery = useQuery({
    queryKey: ['incident', mode, incidentId],
    queryFn: () =>
      mode === 'operator' ? getOperatorIncident(incidentId) : getParticipantIncident(incidentId),
    enabled: incidentId.length > 0,
    retry: false,
  });
  const stateQuery = useQuery({
    queryKey: ['incident-state', incidentId],
    queryFn: () => getIncidentState(incidentId, incidentSessionToken!),
    enabled: Boolean(incidentId && incidentSessionToken),
    refetchInterval: 10_000,
    retry: false,
  });
  const dronesQuery = useQuery({
    queryKey: ['incident-drones', incidentId],
    queryFn: () => getIncidentDrones(incidentId, incidentSessionToken!),
    enabled: Boolean(incidentId && incidentSessionToken),
    refetchInterval: 10_000,
    retry: false,
  });
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('Feed');
  const [sheetLevel, setSheetLevel] = useState(1);
  const [shareOpen, setShareOpen] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  const [inviteSheetOpen, setInviteSheetOpen] = useState(false);
  const [mapVisible, setMapVisible] = useState(false);
  const [coachStep, setCoachStep] = useState<number | null>(null);
  const [locationPromptVisible, setLocationPromptVisible] = useState(false);
  const [manualPlacementEnabled, setManualPlacementEnabled] = useState(false);
  const previousSheetLevel = useRef(sheetLevel);
  const joinMetricSent = useRef(false);
  const addToast = useUiStore((state) => state.addToast);
  const markMapVisible = useCallback(() => setMapVisible(true), []);

  const finishCoach = useCallback(() => {
    window.localStorage.setItem('first-map-coach-complete', '1');
    setCoachStep(null);
  }, []);

  const nextCoachStep = useCallback(() => {
    if (coachStep === null || coachStep >= 2) {
      finishCoach();
      return;
    }
    setCoachStep(coachStep + 1);
  }, [coachStep, finishCoach]);

  useEffect(() => {
    if (!mapVisible || isOperator || coachStep !== null) return;
    if (window.localStorage.getItem('first-map-coach-complete') !== '1') {
      setCoachStep(0);
      return;
    }
    if (!window.localStorage.getItem(`location-choice:${incidentId}`)) {
      setLocationPromptVisible(true);
    }
  }, [mapVisible, isOperator, coachStep, incidentId]);

  useEffect(() => {
    if (coachStep === null) return;
    const timer = window.setTimeout(nextCoachStep, 10_000 / 3);
    return () => window.clearTimeout(timer);
  }, [coachStep, nextCoachStep]);

  useEffect(() => {
    if (!mapVisible || isOperator || joinMetricSent.current) return;
    const startedAt = window.sessionStorage.getItem(`incident-join-start:${incidentId}`);
    const sessionToken = getIncidentSessionToken(incidentId);
    if (!startedAt || !sessionToken) return;
    joinMetricSent.current = true;
    const joinMs = Math.max(0, Math.round(performance.now() - Number(startedAt)));
    void recordParticipantJoinTime(incidentId, sessionToken, joinMs)
      .then(async () => {
        window.sessionStorage.removeItem(`incident-join-start:${incidentId}`);
        await queryClient.invalidateQueries({ queryKey: ['incident-state', incidentId] });
      })
      .catch((error: unknown) => {
        joinMetricSent.current = false;
        addToast(
          error instanceof Error
            ? `Join timing was not saved: ${error.message}`
            : 'Join timing was not saved.',
          'warning',
        );
      });
  }, [mapVisible, isOperator, incidentId, queryClient, addToast]);

  function dismissLocationPrompt(choice: 'shared' | 'later' | 'denied') {
    window.localStorage.setItem(`location-choice:${incidentId}`, choice);
    setLocationPromptVisible(false);
  }

  function savePosition(
    position: { lat: number; lng: number; accuracyM?: number },
    source: 'gps' | 'manual',
  ) {
    if (!incidentSessionToken) return;
    void reportParticipantPosition(incidentId, incidentSessionToken, { ...position, source })
      .then(async () => {
        await queryClient.invalidateQueries({ queryKey: ['incident-state', incidentId] });
        addToast(source === 'manual' ? 'Manual position shared.' : 'Location shared.', 'success');
      })
      .catch((error: unknown) => {
        addToast(
          error instanceof Error
            ? `Could not share location: ${error.message}`
            : 'Could not share location.',
          'warning',
        );
      });
  }

  function requestLocation() {
    if (!navigator.geolocation) {
      dismissLocationPrompt('denied');
      addToast('Location is unavailable in this browser. You can place yourself manually.', 'info');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        dismissLocationPrompt('shared');
        savePosition(
          {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracyM: position.coords.accuracy,
          },
          'gps',
        );
      },
      () => {
        dismissLocationPrompt('denied');
        addToast('Location permission was not granted. You can place yourself manually.', 'info');
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  }

  if (incidentQuery.isPending) {
    return (
      <main className="incident-loading" aria-busy="true">
        Loading incident…
      </main>
    );
  }
  if (incidentQuery.error instanceof ApiError && incidentQuery.error.status === 401 && isOperator) {
    return <Navigate to="/ops" replace />;
  }
  if (!incidentQuery.isSuccess) {
    return (
      <main className="incident-loading" role="alert">
        {incidentQuery.error?.message ?? 'Incident not found.'}
      </main>
    );
  }

  const { incident, serverTime } = incidentQuery.data;
  const inviteSessionToken = isOperator ? incidentSessionToken : null;

  function handleShareAction(action: string) {
    setShareOpen(false);
    setSheetLevel(previousSheetLevel.current);
    addToast(`${action} is ready to connect.`, 'info');
  }

  function toggleShareMenu() {
    if (shareOpen) {
      setShareOpen(false);
      setSheetLevel(previousSheetLevel.current);
      return;
    }

    previousSheetLevel.current = sheetLevel;
    setSheetLevel(0);
    setShareOpen(true);
  }

  return (
    <main
      className={`incident-workspace ${layoutMode}-layout ${isOperator ? 'operator-workspace' : 'participant-workspace'} ${layoutMode === 'phone' ? `sheet-level-${sheetLevel}` : ''}`}
    >
      {layoutMode === 'phone' ? (
        <header className="mobile-status-bar">
          <IncidentStatusBar incident={incident} serverTime={serverTime} compact />
          <div className="mobile-status-actions">
            {isOperator && (
              <button
                type="button"
                className="mobile-invite-button"
                onClick={() => setInviteSheetOpen(true)}
              >
                <Icon name="people" size={16} /> Invite
              </button>
            )}
            <ThemeToggle />
            <FreshnessBadge state="live" />
          </div>
        </header>
      ) : (
        <header className="workspace-header">
          <Link className="brand-lockup workspace-brand" to="/">
            <span className="brand-mark">
              <Icon name="radio" size={19} />
            </span>
            <span>
              FIELD<span className="brand-divider">/</span>LINK
            </span>
          </Link>
          <div className="workspace-incident-title">
            <IncidentStatusBar incident={incident} serverTime={serverTime} />
            <span className="incident-id">{incident.id.slice(0, 8).toUpperCase()}</span>
          </div>
          <div className="header-controls">
            <button type="button" className="header-control" onClick={() => setAlertOpen(true)}>
              <Icon name="alert" size={16} /> Alert
            </button>
            {isOperator && (
              <>
                <button
                  type="button"
                  className="header-control"
                  onClick={() => setInviteSheetOpen(true)}
                >
                  <Icon name="people" size={16} /> Invite people
                </button>
                <Link className="header-control" to={`/review/${incidentId}`}>
                  <Icon name="activity" size={16} /> Review
                </Link>
              </>
            )}
            <ThemeToggle />
          </div>
        </header>
      )}

      {layoutMode !== 'phone' && <ConnectionBanner />}

      <div className="workspace-body">
        <aside className="workspace-panel left-panel" aria-label="Incident people and drones">
          <PeoplePanel participants={stateQuery.data?.participants} />
          <PanelDivider />
          <DronesPanel drones={dronesQuery.data?.drones ?? []} />
          <div className="left-panel-bottom">
            <span className="privacy-lock">
              <Icon name="shield" size={14} /> Incident-only access
            </span>
            {isOperator && (
              <button className="text-button" type="button" onClick={() => setAlertOpen(true)}>
                Preview urgent alert
              </button>
            )}
          </div>
        </aside>

        <section className="map-panel" aria-label="Live incident map">
          <Suspense
            fallback={
              <div className="map-loading">
                <Icon name="radio" size={20} />
                <span>Loading map view…</span>
              </div>
            }
          >
            <MapCanvas
              siteId={incident.siteId}
              incidentId={incident.id}
              sessionToken={incidentSessionToken}
              location={incident.location}
              onMapVisible={markMapVisible}
              participantPositions={stateQuery.data?.participants.flatMap((participant) =>
                participant.position
                  ? [
                      {
                        id: participant.id,
                        displayName: participant.displayName,
                        ...participant.position,
                      },
                    ]
                  : [],
              )}
              manualPlacementEnabled={manualPlacementEnabled}
              onManualPosition={(position) => {
                savePosition(position, 'manual');
                setManualPlacementEnabled(false);
              }}
            />
          </Suspense>
          {!isOperator && mapVisible && coachStep !== null && (
            <section className="map-coach-card" role="dialog" aria-label="Quick map guide">
              <p className="eyebrow">QUICK GUIDE · {coachStep + 1} OF 3</p>
              <h2>{coachSteps[coachStep].title}</h2>
              <p>{coachSteps[coachStep].detail}</p>
              <div className="map-coach-actions">
                <button type="button" className="text-button" onClick={finishCoach}>
                  Skip
                </button>
                <button type="button" className="button button-primary" onClick={nextCoachStep}>
                  {coachStep === 2 ? 'Done' : 'Next'}
                </button>
              </div>
            </section>
          )}
          {!isOperator && mapVisible && coachStep === null && locationPromptVisible && (
            <section className="map-location-prompt" aria-label="Location sharing">
              <p>Share your location so the team and drone pilot know where you are.</p>
              <div>
                <button type="button" className="button button-primary" onClick={requestLocation}>
                  Share location
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => dismissLocationPrompt('later')}
                >
                  Not now
                </button>
              </div>
            </section>
          )}
          {!isOperator && mapVisible && (
            <div className="manual-location-control">
              <button
                type="button"
                className={`button ${manualPlacementEnabled ? 'button-primary' : 'button-secondary'}`}
                aria-pressed={manualPlacementEnabled}
                onClick={() => setManualPlacementEnabled((enabled) => !enabled)}
              >
                <Icon name="mapPin" size={17} /> I am here
              </button>
              {manualPlacementEnabled && <span>Long-press the map to place your marker.</span>}
            </div>
          )}
          <div className="map-toolbar">
            <button
              className="map-tool-button"
              type="button"
              aria-label="Center map"
              onClick={() => addToast('Map centering is a preview control.', 'info')}
            >
              <Icon name="target" size={17} />
            </button>
            <button
              className="map-tool-button"
              type="button"
              aria-label="Map layers"
              onClick={() => addToast('Map layer controls are a preview.', 'info')}
            >
              <Icon name="layers" size={17} />
            </button>
          </div>
          <div className="map-legend">
            <span>
              <i className="legend-team" /> Team
            </span>
            <span>
              <i className="legend-aircraft" /> Aircraft
            </span>
            <span>
              <i className="legend-boundary" /> Search area
            </span>
          </div>
          <div className="map-live-chip">
            <FreshnessBadge state="live" />
            <span>Map data current</span>
          </div>
        </section>

        <aside className="workspace-panel right-panel" aria-label="Incident messages and timeline">
          <MessagesPanel />
          <PanelDivider />
          <FeedPanel />
          <button
            type="button"
            className="urgent-preview-button"
            onClick={() => setAlertOpen(true)}
          >
            <Icon name="alert" size={16} /> Preview urgent message
          </button>
        </aside>
      </div>

      {layoutMode === 'phone' && (
        <>
          <section
            className={`bottom-sheet sheet-level-${sheetLevel}`}
            aria-label={`${activeTab} panel`}
          >
            <button
              className="sheet-handle"
              type="button"
              aria-label="Change panel height"
              onClick={() => setSheetLevel((current) => (current + 1) % 3)}
            >
              <span />
            </button>
            <div className="sheet-heading">
              <div className="sheet-tabs" role="tablist" aria-label="Incident panels">
                {tabs.map((tab) => (
                  <button
                    className={`sheet-tab ${activeTab === tab.name ? 'active' : ''}`}
                    key={tab.name}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.name}
                    onClick={() => setActiveTab(tab.name)}
                  >
                    <Icon name={tab.icon} size={16} />
                    <span>{tab.name}</span>
                    {tab.name === 'Feed' && <i className="tab-unread-dot" />}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="sheet-expand-button"
                aria-label="Snap panel to next height"
                onClick={() => setSheetLevel((current) => (current + 1) % 3)}
              >
                <Icon name="chevron" size={17} />
              </button>
            </div>
            <div className="sheet-content">
              <MobileContent
                tab={activeTab}
                participants={stateQuery.data?.participants}
                drones={dronesQuery.data?.drones ?? []}
              />
            </div>
          </section>
          <div className="share-fab-wrap">
            {shareOpen && <ActionMenu onAction={handleShareAction} />}
            <button
              type="button"
              className={`share-fab ${shareOpen ? 'share-fab-open' : ''}`}
              onClick={toggleShareMenu}
              aria-expanded={shareOpen}
            >
              <Icon name={shareOpen ? 'close' : 'share'} size={19} />
              <span>{shareOpen ? 'Close' : 'Share'}</span>
            </button>
          </div>
        </>
      )}

      {layoutMode !== 'phone' && (
        <div className="tablet-status-strip">
          <span>
            <span className="live-dot" /> LIVE INCIDENT
          </span>
          <FreshnessBadge state="live" />
          <span>Last synced just now</span>
        </div>
      )}

      {alertOpen && <FullScreenAlert onClose={() => setAlertOpen(false)} />}
      {inviteSheetOpen && isOperator && (
        <Suspense fallback={<div className="invite-sheet-loading">Loading invite tools…</div>}>
          <InvitePeopleSheet
            incidentId={incidentId}
            incidentTitle={incident.title}
            sessionToken={inviteSessionToken}
            onClose={() => setInviteSheetOpen(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
