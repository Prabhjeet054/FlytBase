import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import {
  acceptHandover,
  ApiError,
  createHandover,
  createIncidentInvite,
  endIncident,
  getPendingHandover,
  getIncidentSessionToken,
  getIncidentDrones,
  getIncidentEvents,
  getIncidentState,
  getOperatorIncident,
  getParticipantIncident,
  recordParticipantJoinTime,
  shareDroneSnapshot,
  type IncidentDrone,
  type IncidentStateParticipant,
  createAnnotation,
  setIncidentWind,
} from '../api';
import {
  MAYDAY_RADIUS_M,
  droneRequestQueue,
  isDroneTeamRole,
  requestTargetLabel,
  requestTargetPoints,
  type IncidentEvent,
} from '@lir/shared';
import { clearIncidentClientData, readClosedIncident, storeClosedIncident } from '../incidentCache';
import { useLayoutMode } from '../hooks/useLayoutMode';
import { useViewerOffline } from '../hooks/useFreshness';
import { ConnectionBanner } from './ConnectionBanner';
import { DroneLeavingBanner } from './DroneLeavingBanner';
import type { LiveViewShare } from './DroneLiveView';
import {
  LiveRequestPrompt,
  LiveShareFeedCards,
  PhoneLiveSenderBar,
  PhoneLiveViewer,
  usePhoneLiveSender,
} from '../live/PhoneLive';
import { PhotoComposer, PhotoUploadsTray } from '../media/PhotoComposer';
import { KnowledgeWatcher } from '../annotations/SiteKnowledge';
import { photoUploader, usePhotoJobs } from '../media/photoUploader';
import { droneColor, footprintForMap } from './droneMapModel';
import { pinShareLink } from '../map/pinLink';
import { DronesPanel } from './DronesPanel';
import { FreshnessBadge, type FreshnessState } from './FreshnessBadge';
import { Icon, type IconName } from './Icon';
import { IncidentClosedScreen } from './IncidentClosedScreen';
import { IncidentStatusBar } from './IncidentStatusBar';
import { PeopleRoster } from './PeopleRoster';
import { RealtimeDebugPanel } from './RealtimeDebugPanel';
import { IncidentFeed, useMediaQuery } from '../feed/IncidentFeed';
import { askDrone, onAskDrone, onOpenDroneView } from '../droneRequests/askDrone';
import { DroneRequestQueue } from '../droneRequests/DroneRequestQueue';
import { MyDroneRequests } from '../droneRequests/MyDroneRequests';
import {
  RealtimeClient,
  realtimeStore,
  serverNow,
  useRealtimeStore,
  type ConnectionState,
} from '../realtime';
import { ThemeToggle } from './ThemeToggle';
import { useUiStore } from '../stores/ui';
import { LocationSharingCard } from '../position/LocationSharingCard';
import { readLocationChoice, usePositionSharing } from '../position/usePositionSharing';
import { buildMapPeople } from '../map/mapPeople';
import { ZoneChangeWatcher } from '../annotations/ZoneChangeBanner';
import { MessagingPanel, type MessageSendInput } from '../messaging/MessagingPanel';
import {
  MessagingContext,
  useMessagingActions,
  type MessagingActions,
} from '../messaging/MessagingContext';
import { useMessageDelivery } from '../messaging/useMessageDelivery';
import { UrgentTakeover } from '../messaging/UrgentTakeover';
import { FieldStatusBar, type FieldStatus } from '../messaging/FieldStatusBar';
import { UrgentDeliveryPanel } from '../messaging/UrgentDeliveryPanel';

const IncidentMap = lazy(() => import('../map/IncidentMap'));
const InvitePeopleSheet = lazy(() => import('./InvitePeopleSheet'));

type WorkspaceMode = 'operator' | 'participant';
type WorkspaceTab = 'Feed' | 'People' | 'Drones' | 'Messages';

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

const rosterEventTypes: IncidentEvent['type'][] = [
  'participant.joined',
  'participant.left',
  'participant.connected',
  'participant.disconnected',
  'participant.updated',
  'position.sampled',
  'handover.note',
  'ownership.transferred',
];

const initialHandoverNote =
  'Current situation:\nOpen issues:\nPending requests:\n\nAuto-summary placeholder — add the incident summary when available.';

const connectionFreshness: Record<ConnectionState, FreshnessState> = {
  connected: 'live',
  connecting: 'delayed',
  reconnecting: 'delayed',
  offline: 'disconnected',
};

function FullScreenAlert({
  urgentMessage,
  incidentTitle,
  onClose,
}: {
  urgentMessage?: { id: string; body: string; senderName: string; createdAt: number };
  incidentTitle?: string;
  onClose: () => void;
}) {
  const timeText = urgentMessage
    ? new Date(urgentMessage.createdAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Just now';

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
        <p className="eyebrow">{urgentMessage ? 'URGENT MESSAGE' : 'URGENT MESSAGE · PREVIEW'}</p>
        <h2 id="urgent-title">{urgentMessage ? urgentMessage.body : 'All teams check in now'}</h2>
        <p>
          {urgentMessage
            ? `${urgentMessage.senderName} sent an urgent message to everyone on this incident.`
            : 'Operator Alex Morgan sent an urgent message to everyone on this incident.'}
        </p>
        <div className="urgent-time">
          <span className="live-dot" /> {timeText} ·{' '}
          {incidentTitle ?? 'North Ridge Search & Rescue'}
        </div>
        <button className="button button-light button-large" type="button" onClick={onClose}>
          Acknowledge <Icon name="check" size={18} />
        </button>
      </div>
    </div>
  );
}

function FeedPanel({
  handoverAnnouncement,
  incidentId,
  sessionToken,
  siteId,
  viewerParticipantId,
  onOpenLive,
  getClient,
  compact = false,
}: {
  handoverAnnouncement: { text: string; time: string } | null;
  incidentId?: string;
  sessionToken?: string | null;
  siteId?: string;
  viewerParticipantId?: string;
  onOpenLive?: (shareId: string) => void;
  getClient: () => RealtimeClient | null;
  compact?: boolean;
}) {
  if (!incidentId) return null;
  return (
    <IncidentFeed
      incidentId={incidentId}
      sessionToken={sessionToken ?? null}
      {...(siteId ? { siteId } : {})}
      {...(viewerParticipantId ? { viewerParticipantId } : {})}
      getClient={getClient}
      compact={compact}
      pinned={
        <>
          <MyDroneRequests {...(viewerParticipantId ? { viewerParticipantId } : {})} />
          {onOpenLive && (
            <LiveShareFeedCards
              incidentId={incidentId}
              {...(siteId ? { siteId } : {})}
              sessionToken={sessionToken ?? null}
              {...(viewerParticipantId ? { selfParticipantId: viewerParticipantId } : {})}
              onOpen={onOpenLive}
            />
          )}
          {handoverAnnouncement && (
            <article className="feed-row handover-feed-row">
              <time>{handoverAnnouncement.time}</time>
              <span className="feed-icon">
                <Icon name="people" size={15} />
              </span>
              <div>
                <strong>{handoverAnnouncement.text}</strong>
                <small>Command handover · incident event log</small>
              </div>
            </article>
          )}
        </>
      }
    />
  );
}

function MessagesPanel({
  canSendUrgent = false,
  viewerParticipantId,
  prefill,
  phone = false,
}: {
  canSendUrgent?: boolean;
  onSendMessage?: (body: string, urgent: boolean) => Promise<void>;
  viewerParticipantId?: string;
  prefill?: { text: string; token: number } | null;
  phone?: boolean;
}) {
  const actions = useMessagingActions();
  const role = useRealtimeStore((state) =>
    viewerParticipantId ? state.incidentState.participants[viewerParticipantId]?.role : undefined,
  );
  if (!actions) return null;
  return (
    <MessagingPanel
      incidentId={actions.incidentId}
      {...(actions.siteId ? { siteId: actions.siteId } : {})}
      sessionToken={actions.sessionToken}
      {...(viewerParticipantId ? { viewerParticipantId } : {})}
      canSendUrgent={canSendUrgent}
      prefill={prefill ?? null}
      onSend={actions.send}
      onRead={actions.read}
      onAck={actions.ack}
      onCreateGroup={actions.createGroup}
      compact={phone && role === 'field'}
    />
  );
}

function MobileContent({
  tab,
  handoverAnnouncement,
  participants,
  teams,
  drones,
  incidentId,
  incidentLocation,
  siteId,
  viewerParticipantId,
  sessionToken,
  canSendUrgent,
  droneTeam = false,
  onSendMessage,
  onRequestStill,
  onDroneDetailChange,
  focusRequest,
  onMarkPlace,
  onShareView,
  onSendToParamedics,
  messagePrefill,
  onOpenLive,
  getClient,
}: {
  onOpenLive?: (shareId: string) => void;
  getClient: () => RealtimeClient | null;
  messagePrefill?: { text: string; token: number } | null;
  tab: WorkspaceTab;
  handoverAnnouncement: { text: string; time: string } | null;
  participants?: IncidentStateParticipant[];
  teams?: Array<{ name: string; capacity: number }>;
  drones: IncidentDrone[];
  incidentId: string;
  incidentLocation: { lat: number; lng: number };
  siteId?: string;
  viewerParticipantId?: string;
  sessionToken: string | null;
  canSendUrgent: boolean;
  droneTeam?: boolean;
  onSendMessage: (body: string, urgent: boolean) => Promise<void>;
  onRequestStill: (droneId: string) => void;
  onDroneDetailChange: (open: boolean, droneId?: string | null) => void;
  focusRequest?: { droneId: string; token: number } | null;
  onMarkPlace?: (input: { lat: number; lng: number; label: string }) => void;
  onShareView?: (input: LiveViewShare) => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
}) {
  if (tab === 'People') {
    return (
      <PeopleRoster
        incidentId={incidentId}
        incidentLocation={incidentLocation}
        participants={participants}
        teams={teams}
        sessionToken={sessionToken}
      />
    );
  }
  if (tab === 'Drones') {
    return (
      <>
        {droneTeam && <DroneRequestQueue getClient={getClient} />}
        <DronesPanel
          drones={drones}
          incidentId={incidentId}
          sessionToken={sessionToken}
          siteId={siteId}
          viewerParticipantId={viewerParticipantId}
          layout="phone"
          canManageDrones={canSendUrgent}
          onRequestStill={onRequestStill}
          onDetailChange={onDroneDetailChange}
          focusRequest={focusRequest}
          incidentLocation={incidentLocation}
          onMarkPlace={onMarkPlace}
          onShareView={onShareView}
          onSendToParamedics={onSendToParamedics}
        />
      </>
    );
  }
  if (tab === 'Messages') {
    return (
      <MessagesPanel
        canSendUrgent={canSendUrgent}
        onSendMessage={onSendMessage}
        viewerParticipantId={viewerParticipantId}
        prefill={messagePrefill}
        phone
      />
    );
  }
  return (
    <FeedPanel
      handoverAnnouncement={handoverAnnouncement}
      incidentId={incidentId}
      sessionToken={sessionToken}
      {...(siteId ? { siteId } : {})}
      {...(viewerParticipantId ? { viewerParticipantId } : {})}
      {...(onOpenLive ? { onOpenLive } : {})}
      getClient={getClient}
      compact
    />
  );
}

function ActionMenu({ onAction }: { onAction: (action: string) => void }) {
  const actions: { label: string; icon: IconName; action: string }[] = [
    { label: 'Share a photo', icon: 'camera', action: 'Photo sharing' },
    { label: 'Go live', icon: 'radio', action: 'Go live' },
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
  const navigate = useNavigate();
  const incidentSessionToken = getIncidentSessionToken(incidentId);
  const [closedIncident, setClosedIncident] = useState(() =>
    isOperator || !incidentId ? null : readClosedIncident(incidentId),
  );
  const incidentQuery = useQuery({
    queryKey: ['incident', mode, incidentId],
    queryFn: () =>
      mode === 'operator' ? getOperatorIncident(incidentId) : getParticipantIncident(incidentId),
    enabled: incidentId.length > 0 && (isOperator || !closedIncident),
    retry: false,
  });
  const stateQuery = useQuery({
    queryKey: ['incident-state', incidentId],
    queryFn: () => getIncidentState(incidentId, incidentSessionToken!),
    enabled: Boolean(incidentId && incidentSessionToken && (isOperator || !closedIncident)),
    refetchInterval: 10_000,
    retry: false,
  });
  const dronesQuery = useQuery({
    queryKey: ['incident-drones', incidentId],
    queryFn: () => getIncidentDrones(incidentId, incidentSessionToken!),
    enabled: Boolean(incidentId && incidentSessionToken && (isOperator || !closedIncident)),
    refetchInterval: 10_000,
    retry: false,
  });
  const eventsQuery = useQuery({
    queryKey: ['incident-events', incidentId],
    queryFn: () => getIncidentEvents(incidentId, incidentSessionToken!),
    enabled: Boolean(incidentId && incidentSessionToken && (isOperator || !closedIncident)),
    retry: false,
  });
  const queryClient = useQueryClient();
  const handoverQuery = useQuery({
    queryKey: ['incident-handover-pending', incidentId],
    queryFn: () => getPendingHandover(incidentId, incidentSessionToken!),
    enabled: Boolean(incidentId && incidentSessionToken && !isOperator && !closedIncident),
    retry: false,
  });
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('Feed');
  const [leftTab, setLeftTab] = useState<'People' | 'Drones'>('People');
  const [droneDetailOpen, setDroneDetailOpen] = useState(false);
  const [viewedDroneId, setViewedDroneId] = useState<string | null>(null);
  const [droneFocus, setDroneFocus] = useState<{ droneId: string; token: number } | null>(null);
  const droneFocusToken = useRef(0);
  const [sheetLevel, setSheetLevel] = useState(1);
  const [shareOpen, setShareOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const uploader = photoUploader(getIncidentSessionToken);
  const photoJobs = usePhotoJobs(uploader, incidentId);
  const [alertOpen, setAlertOpen] = useState(false);
  const [inviteSheetOpen, setInviteSheetOpen] = useState(false);
  const [endDialogOpen, setEndDialogOpen] = useState(false);
  const [handoverDialogOpen, setHandoverDialogOpen] = useState(false);
  const [endConfirmation, setEndConfirmation] = useState('');
  const [handoverTarget, setHandoverTarget] = useState('');
  const [handoverNote, setHandoverNote] = useState(initialHandoverNote);
  const [handoverInvite, setHandoverInvite] = useState<{
    id: string;
    url: string;
    code: string;
  } | null>(null);
  const [commandBusy, setCommandBusy] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [handoverAnnouncement, setHandoverAnnouncement] = useState<{
    text: string;
    time: string;
  } | null>(null);
  const [mapVisible, setMapVisible] = useState(false);
  const [coachStep, setCoachStep] = useState<number | null>(null);
  const [locationPromptVisible, setLocationPromptVisible] = useState(false);
  const [manualPlacementEnabled, setManualPlacementEnabled] = useState(false);
  const [debugStatsOpen, setDebugStatsOpen] = useState(false);
  const [messagePrefill, setMessagePrefill] = useState<{ text: string; token: number } | null>(
    null,
  );
  const previousSheetLevel = useRef(sheetLevel);
  const joinMetricSent = useRef(false);
  const realtimeClientRef = useRef<RealtimeClient | null>(null);
  const [realtimeClient, setRealtimeClient] = useState<RealtimeClient | null>(null);
  const selfRole = stateQuery.data?.participants.find((participant) => participant.isSelf)?.role;
  const positionSharing = usePositionSharing({
    client: realtimeClient,
    incidentId,
    autoStart: selfRole !== undefined && selfRole !== 'remote',
    active: !isOperator && !closedIncident && selfRole !== undefined,
  });
  const connectionState = useRealtimeStore((state) => state.connectionState);
  const viewerOffline = useViewerOffline();
  const realtimeParticipants = useRealtimeStore((state) => state.incidentState.participants);
  const realtimeDrones = useRealtimeStore((state) => state.incidentState.drones);
  const droneTrails = useRealtimeStore((state) => state.droneTrails);
  const presenceMeta = useRealtimeStore((state) => state.presenceMeta);
  const addToast = useUiStore((state) => state.addToast);
  const [viewingShareId, setViewingShareId] = useState<string | null>(null);
  const liveNotice = useCallback((text: string) => addToast(text, 'info'), [addToast]);
  const getRealtimeClient = useCallback(() => realtimeClientRef.current, []);
  // The side panel is hidden on phones; its feed would only duplicate the sheet's work.
  const phoneWidth = useMediaQuery('(max-width: 767px)');
  const selfIdForLive = stateQuery.data?.participants.find((participant) => participant.isSelf)?.id;
  const liveSender = usePhoneLiveSender({
    getClient: getRealtimeClient,
    ...(selfIdForLive ? { selfParticipantId: selfIdForLive } : {}),
    onNotice: liveNotice,
  });
  const markMapVisible = useCallback(() => setMapVisible(true), []);
  const openDroneFromMap = useCallback((droneId: string) => {
    droneFocusToken.current += 1;
    setLeftTab('Drones');
    setActiveTab('Drones');
    setDroneDetailOpen(true);
    setViewedDroneId(droneId);
    setSheetLevel(2);
    setDroneFocus({ droneId, token: droneFocusToken.current });
  }, []);

  useEffect(() => {
    if (
      isOperator ||
      closedIncident ||
      !(incidentQuery.error instanceof ApiError) ||
      incidentQuery.error.status !== 410
    ) {
      return;
    }
    const closed = { endedAt: null, closedBy: 'incident owner' };
    storeClosedIncident(incidentId, closed);
    setClosedIncident(closed);
    void clearIncidentClientData(incidentId, incidentSessionToken, queryClient).catch(
      (error: unknown) => console.error('Incident cache cleanup failed.', error),
    );
  }, [
    closedIncident,
    incidentId,
    incidentQuery.error,
    incidentSessionToken,
    isOperator,
    queryClient,
  ]);

  useEffect(() => {
    const participants = stateQuery.data?.participants ?? [];
    const latestTransfer = [...(eventsQuery.data?.events ?? [])]
      .reverse()
      .find((event) => event.type === 'ownership.transferred');
    if (!latestTransfer || latestTransfer.type !== 'ownership.transferred') return;
    const from = participants.find(
      (participant) => participant.id === latestTransfer.payload.fromParticipantId,
    );
    const to = participants.find(
      (participant) => participant.id === latestTransfer.payload.toParticipantId,
    );
    const time = new Date(latestTransfer.occurredAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    setHandoverAnnouncement({
      text: `Command handed from ${from?.displayName ?? 'previous commander'} to ${to?.displayName ?? 'new commander'} at ${time}`,
      time,
    });
  }, [eventsQuery.data, stateQuery.data]);

  const watchedDroneIds = Object.values(realtimeDrones)
    .filter((drone) => drone.attached)
    .map((drone) => drone.id)
    .sort()
    .join(',');

  useEffect(() => {
    realtimeClientRef.current?.watchDroneStreams(watchedDroneIds ? watchedDroneIds.split(',') : []);
  }, [watchedDroneIds, connectionState]);

  useEffect(() => {
    if (!incidentId || !incidentSessionToken || (closedIncident && !isOperator)) return;
    const client = new RealtimeClient({
      incidentId,
      sessionToken: incidentSessionToken,
    });
    realtimeClientRef.current = client;
    setRealtimeClient(client);
    const offEvent = client.onEvent((event: IncidentEvent) => {
      if (event.incidentId !== incidentId) return;
      if (event.type === 'incident.ended') {
        if (!isOperator) {
          const closed = { endedAt: event.payload.endedAt, closedBy: event.payload.closedBy };
          storeClosedIncident(incidentId, closed);
          setClosedIncident(closed);
          void clearIncidentClientData(incidentId, incidentSessionToken, queryClient).catch(
            (error: unknown) => console.error('Incident cache cleanup failed.', error),
          );
        } else {
          void queryClient.invalidateQueries({ queryKey: ['ops', 'incidents'] });
        }
        return;
      }
      if (event.type === 'drone.registered' || event.type === 'drone.removed') {
        void queryClient.invalidateQueries({ queryKey: ['incident-drones', incidentId] });
        void queryClient.invalidateQueries({
          queryKey: ['incident-drones-available', incidentId],
        });
      }
      if (!rosterEventTypes.includes(event.type)) return;
      if (event.type === 'participant.joined') {
        addToast(`${event.payload.displayName} joined the incident.`, 'info');
      }
      if (event.type === 'participant.left') {
        const cachedState = queryClient.getQueryData<{
          participants: IncidentStateParticipant[];
        }>(['incident-state', incidentId]);
        const participant = cachedState?.participants.find(
          (item) => item.id === event.payload.participantId,
        );
        const leftTime = new Date(event.payload.leftAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        addToast(
          `${participant?.displayName ?? 'A participant'} left the incident at ${leftTime}.`,
          'info',
        );
      }
      if (event.type === 'handover.note') {
        void queryClient.invalidateQueries({
          queryKey: ['incident-handover-pending', incidentId],
        });
        void queryClient.invalidateQueries({ queryKey: ['incident-events', incidentId] });
      }
      if (event.type === 'ownership.transferred') {
        const cachedState = queryClient.getQueryData<{
          participants: IncidentStateParticipant[];
        }>(['incident-state', incidentId]);
        const from = cachedState?.participants.find(
          (item) => item.id === event.payload.fromParticipantId,
        );
        const to = cachedState?.participants.find(
          (item) => item.id === event.payload.toParticipantId,
        );
        const time = new Date(event.occurredAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });
        const announcement = `Command handed from ${from?.displayName ?? 'previous commander'} to ${to?.displayName ?? 'new commander'} at ${time}`;
        setHandoverAnnouncement({ text: announcement, time });
        addToast(announcement, 'info');
        void queryClient.invalidateQueries({ queryKey: ['incident', mode, incidentId] });
        void queryClient.invalidateQueries({
          queryKey: ['incident-handover-pending', incidentId],
        });
        void queryClient.invalidateQueries({ queryKey: ['incident-events', incidentId] });
      }
      void queryClient.invalidateQueries({ queryKey: ['incident-state', incidentId] });
    });
    void client.connect();
    return () => {
      offEvent();
      client.disconnect();
      if (realtimeClientRef.current === client) {
        realtimeClientRef.current = null;
      }
      setRealtimeClient((current) => (current === client ? null : current));
    };
  }, [addToast, closedIncident, incidentId, incidentSessionToken, isOperator, mode, queryClient]);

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
    if (!readLocationChoice(incidentId) && selfRole !== undefined && selfRole !== 'remote') {
      setLocationPromptVisible(true);
    }
  }, [mapVisible, isOperator, coachStep, incidentId, selfRole]);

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

  function requestLocation() {
    setLocationPromptVisible(false);
    if (!navigator.geolocation) {
      dismissLocationPrompt('denied');
      addToast('Location is unavailable in this browser. You can place yourself manually.', 'info');
      return;
    }
    positionSharing.shareGps();
  }

  async function submitEndIncident(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (endConfirmation !== 'END' || !incidentSessionToken) return;
    setCommandBusy(true);
    setCommandError(null);
    try {
      const ended = await endIncident(incidentId, incidentSessionToken);
      setEndDialogOpen(false);
      if (isOperator) {
        navigate(`/review/${incidentId}`, { replace: true });
      } else {
        const closed = {
          endedAt: ended.incident.endedAt ?? null,
          closedBy: ended.closedBy,
        };
        storeClosedIncident(incidentId, closed);
        setClosedIncident(closed);
        void clearIncidentClientData(incidentId, incidentSessionToken, queryClient).catch(
          (error: unknown) => console.error('Incident cache cleanup failed.', error),
        );
      }
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : 'Could not close the incident.');
    } finally {
      setCommandBusy(false);
    }
  }

  async function submitHandover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!incidentSessionToken || !handoverTarget || !handoverNote.trim()) return;
    setCommandBusy(true);
    setCommandError(null);
    try {
      let targetInviteId: string | undefined;
      let targetParticipantId: string | undefined;
      if (handoverTarget === '__new_commander__') {
        let invite = handoverInvite;
        if (!invite) {
          const created = await createIncidentInvite(incidentId, incidentSessionToken, {
            label: 'Day commander',
            maxUses: 1,
            defaultRole: 'commander',
          });
          invite = {
            id: created.invite.id,
            url: created.url,
            code: created.code,
          };
          setHandoverInvite(invite);
        }
        targetInviteId = invite.id;
      } else {
        targetParticipantId = handoverTarget;
      }
      await createHandover(incidentId, incidentSessionToken, {
        note: handoverNote.trim(),
        ...(targetParticipantId ? { targetParticipantId } : {}),
        ...(targetInviteId ? { targetInviteId } : {}),
      });
      setHandoverTarget('');
      if (!targetInviteId) setHandoverDialogOpen(false);
      addToast('Handover note shared. Command transfers when the recipient accepts.', 'success');
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : 'Could not create the handover.');
    } finally {
      setCommandBusy(false);
    }
  }

  async function acceptPendingHandover() {
    const pending = handoverQuery.data?.handover;
    if (!pending || !incidentSessionToken) return;
    setCommandBusy(true);
    setCommandError(null);
    try {
      await acceptHandover(incidentId, pending.id, incidentSessionToken);
      await queryClient.invalidateQueries({ queryKey: ['incident-state', incidentId] });
      await queryClient.invalidateQueries({
        queryKey: ['incident-handover-pending', incidentId],
      });
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : 'Could not accept the handover.');
    } finally {
      setCommandBusy(false);
    }
  }

  const sendQuickMessage = useCallback(async (body: string, urgent: boolean = false) => {
    const client = realtimeClientRef.current;
    if (!client) return;
    await client.sendCommand('message.send', {
      audience: { type: 'all' },
      priority: urgent ? 'urgent' : 'normal',
      requiresAck: urgent,
      body,
      attachments: [],
    });
  }, []);

  const sendMessage = useCallback(async (input: MessageSendInput) => {
    await realtimeClientRef.current?.sendCommand('message.send', {
      audience: input.audience,
      priority: input.urgent ? 'urgent' : 'normal',
      requiresAck: input.urgent,
      body: input.body,
      attachments: input.attachments,
      ...(input.context ? { context: input.context } : {}),
      ...(input.tag ? { tag: input.tag } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    });
  }, []);
  const markMessageRead = useCallback((messageId: string) => {
    const at = Math.round(serverNow());
    void realtimeClientRef.current?.sendCommand('receipt.update', {
      messageId,
      deliveredAt: at,
      readAt: at,
    });
  }, []);
  const ackMessage = useCallback((messageId: string) => {
    const at = Math.round(serverNow());
    void realtimeClientRef.current?.sendCommand('receipt.update', {
      messageId,
      deliveredAt: at,
      readAt: at,
      ackedAt: at,
    });
  }, []);
  const createGroup = useCallback(async (name: string, memberIds: string[]) => {
    const groupId = crypto.randomUUID();
    await realtimeClientRef.current?.sendCommand('group.create', { groupId, name, memberIds });
    return groupId;
  }, []);
  const messagingActions = useMemo<MessagingActions>(
    () => ({
      incidentId,
      ...(incidentQuery.data?.incident.siteId
        ? { siteId: incidentQuery.data.incident.siteId }
        : {}),
      sessionToken: incidentSessionToken,
      send: sendMessage,
      read: markMessageRead,
      ack: ackMessage,
      createGroup,
    }),
    [
      incidentId,
      incidentQuery.data?.incident.siteId,
      incidentSessionToken,
      sendMessage,
      markMessageRead,
      ackMessage,
      createGroup,
    ],
  );
  useMessageDelivery(selfIdForLive, (messageId) => {
    void realtimeClientRef.current?.sendCommand('receipt.update', {
      messageId,
      deliveredAt: Math.round(serverNow()),
    });
  });

  const selfForStatus = stateQuery.data?.participants.find((participant) => participant.isSelf);
  const sendFieldStatus = useCallback(
    (status: FieldStatus) => {
      const me = selfForStatus
        ? realtimeStore.getState().incidentState.participants[selfForStatus.id]
        : undefined;
      const help = status === 'Need help';
      void realtimeClientRef.current?.sendCommand('message.send', {
        audience: { type: 'command' },
        priority: help ? 'urgent' : 'normal',
        requiresAck: false,
        body: help ? `Need help — ${selfForStatus?.displayName ?? 'responder'}` : status,
        attachments: [],
        tag: 'status',
        ...(me?.position ? { context: { lat: me.position.lat, lng: me.position.lng } } : {}),
      });
    },
    [selfForStatus],
  );
  const sendMayday = useCallback(async () => {
    const name = selfForStatus?.displayName ?? 'responder';
    let position = selfForStatus
      ? realtimeStore.getState().incidentState.participants[selfForStatus.id]?.position
      : undefined;
    if (!position && navigator.geolocation) {
      position = await new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (fix) => resolve({ lat: fix.coords.latitude, lng: fix.coords.longitude } as never),
          () => resolve(undefined),
          { enableHighAccuracy: true, timeout: 4_000, maximumAge: 10_000 },
        );
      });
    }
    positionSharing.emergency();
    void realtimeClientRef.current?.sendCommand('message.send', {
      audience: position
        ? {
            type: 'radius',
            lat: position.lat,
            lng: position.lng,
            radiusM: MAYDAY_RADIUS_M,
            label: `within ${MAYDAY_RADIUS_M} m of ${name}`,
          }
        : { type: 'command' },
      priority: 'urgent',
      requiresAck: true,
      body: `MAYDAY — ${name} needs help`,
      attachments: [],
      tag: 'mayday',
      ...(position ? { context: { lat: position.lat, lng: position.lng } } : {}),
    });
  }, [positionSharing, selfForStatus]);

  const requestDroneStill = useCallback((droneId: string) => {
    realtimeClientRef.current?.requestVideoStill(droneId);
  }, []);

  const markPlace = useCallback((input: { lat: number; lng: number; label: string }) => {
    void realtimeClientRef.current?.sendCommand('annotation.submit', {
      kind: 'point',
      category: 'note',
      label: input.label,
      geometry: { type: 'Point', coordinates: [input.lng, input.lat] },
    });
  }, []);

  const sharePoint = useCallback((point: { lat: number; lng: number }) => {
    const link = pinShareLink(window.location.href, point);
    void realtimeClientRef.current?.sendCommand('message.send', {
      audience: { type: 'all' },
      priority: 'normal',
      requiresAck: false,
      body: `Shared a point ${link}`,
      attachments: [],
      context: { lat: point.lat, lng: point.lng },
    });
  }, []);

  const askDroneToLook = useCallback((point: { lat: number; lng: number }) => {
    askDrone({ kind: 'look_at', target: { lat: point.lat, lng: point.lng } });
  }, []);

  // Every "ask the drone team" entry point (map menu, cards, roster, feed) lands here.
  useEffect(
    () =>
      onAskDrone((ask) => {
        void realtimeClientRef.current?.sendCommand('drone_request.submit', {
          kind: ask.kind,
          target: ask.target,
          note: ask.note ?? '',
          ...(ask.urgency ? { urgency: ask.urgency } : {}),
          ...(ask.targetLabel ? { targetLabel: ask.targetLabel } : {}),
          ...(ask.sourceMediaId ? { sourceMediaId: ask.sourceMediaId } : {}),
        });
        addToast('Sent to the drone team. You will see their answer in the feed.', 'success');
      }),
    [addToast],
  );
  useEffect(() => onOpenDroneView(openDroneFromMap), [openDroneFromMap]);

  const shareLiveView = useCallback(
    async (input: LiveViewShare) => {
      if (!incidentSessionToken) return;
      try {
        await shareDroneSnapshot(incidentId, incidentSessionToken, input);
        addToast('Shared this view into the incident feed.', 'success');
      } catch (error) {
        addToast(error instanceof Error ? error.message : 'Could not share this view.', 'warning');
      }
    },
    [addToast, incidentId, incidentSessionToken],
  );

  const sendDetectionToParamedics = useCallback(
    (input: { body: string; lat: number; lng: number; droneId: string }) => {
      void realtimeClientRef.current?.sendCommand('message.send', {
        audience: { type: 'group', groupId: 'org:Paramedics' },
        priority: 'normal',
        requiresAck: false,
        body: input.body,
        attachments: [],
        context: { lat: input.lat, lng: input.lng, droneId: input.droneId },
      });
    },
    [],
  );

  const handleDroneDetail = useCallback((open: boolean, droneId?: string | null) => {
    setDroneDetailOpen(open);
    setViewedDroneId(open ? (droneId ?? null) : null);
    if (open) setSheetLevel(2);
  }, []);

  const realtimeRequests = useRealtimeStore((state) => state.incidentState.droneRequests);
  const realtimeAnnotations = useRealtimeStore((state) => state.incidentState.annotations);
  const requestTargets = useMemo(() => {
    const state = realtimeStore.getState().incidentState;
    return droneRequestQueue(Object.values(realtimeRequests)).flatMap((request) => {
      const point = requestTargetPoints(state, request.target)[0];
      return point
        ? [
            {
              id: request.id,
              lat: point.lat,
              lng: point.lng,
              label: `Drone request: ${requestTargetLabel(state, request)}`,
            },
          ]
        : [];
    });
    // Positions of followed people move the marker too.
  }, [realtimeRequests, realtimeAnnotations, realtimeParticipants]);
  if (closedIncident && !isOperator) {
    return <IncidentClosedScreen closed={closedIncident} />;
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
  const selfParticipant = stateQuery.data?.participants.find((participant) => participant.isSelf);
  const currentOwnerId =
    stateQuery.data?.incident.ownerParticipantId ?? incident.ownerParticipantId;
  const isCurrentOwner = selfParticipant?.id === currentOwnerId;
  const droneTeam = isOperator || isDroneTeamRole(selfParticipant?.role);
  const canManageInvites =
    isOperator || selfParticipant?.role === 'owner' || selfParticipant?.role === 'commander';
  const inviteSessionToken = canManageInvites ? incidentSessionToken : null;
  const photoTeams = (stateQuery.data?.teams ?? []).map((team) => team.name);

  function handleShareAction(action: string) {
    setShareOpen(false);
    setSheetLevel(previousSheetLevel.current);
    if (action === 'Photo sharing') {
      setPhotoOpen(true);
      return;
    }
    if (action === 'Go live') {
      void liveSender.start();
      return;
    }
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
    <MessagingContext.Provider value={messagingActions}>
      <main
        className={`incident-workspace ${layoutMode}-layout ${isOperator ? 'operator-workspace' : 'participant-workspace'} ${layoutMode === 'phone' ? `sheet-level-${sheetLevel}` : ''}`}
        data-connection-state={connectionState}
        data-viewer-offline={viewerOffline ? 'true' : 'false'}
      >
        <ConnectionBanner />
        <PhoneLiveSenderBar sender={liveSender} />
        <LiveRequestPrompt
          {...(selfParticipant?.id ? { selfParticipantId: selfParticipant.id } : {})}
          onAccept={(requestId) => void liveSender.start(requestId)}
          onDecline={(requestId) =>
            void realtimeClientRef.current?.sendCommand('live_share.decline', { requestId })
          }
        />
        {viewingShareId && (
          <PhoneLiveViewer
            shareId={viewingShareId}
            incidentId={incidentId}
            {...(incident.siteId ? { siteId: incident.siteId } : {})}
            sessionToken={incidentSessionToken}
            onClose={() => setViewingShareId(null)}
          />
        )}
        <DroneLeavingBanner
          viewerParticipantId={selfParticipant?.id}
          viewedDroneId={viewedDroneId}
        />
        <KnowledgeWatcher
          {...(selfParticipant?.id ? { selfParticipantId: selfParticipant.id } : {})}
          onAck={(annotationId) => {
            const at = Math.round(serverNow());
            void realtimeClientRef.current?.sendCommand('receipt.update', {
              messageId: annotationId,
              subject: 'knowledge',
              deliveredAt: at,
              readAt: at,
              ackedAt: at,
            });
          }}
        />
        <ZoneChangeWatcher
          selfParticipantId={selfParticipant?.id}
          onSeen={(zoneId) => {
            const at = Math.round(serverNow());
            void realtimeClientRef.current?.sendCommand('receipt.update', {
              messageId: zoneId,
              subject: 'zone',
              deliveredAt: at,
              readAt: at,
              ackedAt: at,
            });
          }}
        />
        {layoutMode === 'phone' ? (
          <header className="mobile-status-bar">
            <IncidentStatusBar
              incident={incident}
              serverTime={serverTime}
              compact
              selfParticipantId={selfParticipant?.id}
            />
            <div className="mobile-status-actions">
              {canManageInvites && (
                <button
                  type="button"
                  className="mobile-invite-button"
                  onClick={() => setInviteSheetOpen(true)}
                >
                  Invite
                </button>
              )}
              {isCurrentOwner && (
                <>
                  <button
                    type="button"
                    className="mobile-invite-button"
                    onClick={() => setHandoverDialogOpen(true)}
                  >
                    Hand over
                  </button>
                  <button
                    type="button"
                    className="mobile-invite-button"
                    onClick={() => {
                      setCommandError(null);
                      setEndDialogOpen(true);
                    }}
                  >
                    End
                  </button>
                </>
              )}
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
              <FreshnessBadge state={connectionFreshness[connectionState]} compact />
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
              <IncidentStatusBar
                incident={incident}
                serverTime={serverTime}
                selfParticipantId={selfParticipant?.id}
              />
              <span className="incident-id">{incident.id.slice(0, 8).toUpperCase()}</span>
            </div>
            <div className="header-controls">
              <button type="button" className="header-control" onClick={() => setAlertOpen(true)}>
                <Icon name="alert" size={16} /> Alert
              </button>
              {isCurrentOwner && (
                <>
                  <button
                    type="button"
                    className="header-control"
                    onClick={() => {
                      setCommandError(null);
                      setHandoverDialogOpen(true);
                    }}
                  >
                    <Icon name="people" size={16} /> Hand over command
                  </button>
                  <button
                    type="button"
                    className="header-control command-end-button"
                    onClick={() => {
                      setCommandError(null);
                      setEndDialogOpen(true);
                    }}
                  >
                    End incident
                  </button>
                </>
              )}
              {canManageInvites && (
                <button
                  type="button"
                  className="header-control"
                  onClick={() => setInviteSheetOpen(true)}
                >
                  <Icon name="people" size={16} /> Invite people
                </button>
              )}
              {isOperator && (
                <Link className="header-control" to={`/review/${incidentId}`}>
                  <Icon name="activity" size={16} /> Review
                </Link>
              )}
              <ThemeToggle />
            </div>
          </header>
        )}

        {!isOperator && handoverQuery.data?.handover && (
          <section className="handover-offer-banner" role="status">
            <div>
              <strong>Command handover awaiting your acceptance</strong>
              <span>From {handoverQuery.data.handover.fromDisplayName}</span>
              <p>{handoverQuery.data.handover.note}</p>
            </div>
            <button
              type="button"
              className="button button-primary"
              disabled={commandBusy}
              onClick={() => void acceptPendingHandover()}
            >
              {commandBusy ? 'Accepting…' : 'Accept command'}
            </button>
          </section>
        )}

        <div className="workspace-body">
          <aside className="workspace-panel left-panel" aria-label="Incident people and drones">
            <div className="left-panel-tabs" role="tablist" aria-label="People and drones">
              <button
                type="button"
                role="tab"
                className={leftTab === 'People' ? 'active' : ''}
                aria-selected={leftTab === 'People'}
                onClick={() => setLeftTab('People')}
              >
                People
              </button>
              <button
                type="button"
                role="tab"
                className={leftTab === 'Drones' ? 'active' : ''}
                aria-selected={leftTab === 'Drones'}
                onClick={() => setLeftTab('Drones')}
              >
                Drones
              </button>
            </div>
            <div className="left-panel-body">
              {leftTab === 'People' ? (
                <PeopleRoster
                  incidentId={incidentId}
                  incidentLocation={incident.location}
                  participants={stateQuery.data?.participants}
                  teams={stateQuery.data?.teams}
                  sessionToken={incidentSessionToken}
                />
              ) : (
                <>
                  {droneTeam && <DroneRequestQueue getClient={getRealtimeClient} />}
                  <DronesPanel
                    drones={dronesQuery.data?.drones ?? []}
                    incidentId={incidentId}
                    sessionToken={incidentSessionToken}
                    siteId={incident.siteId}
                    viewerParticipantId={selfParticipant?.id}
                    layout="desktop"
                    canManageDrones={isCurrentOwner || isOperator}
                    onRequestStill={requestDroneStill}
                    focusRequest={droneFocus}
                    incidentLocation={incident.location}
                    onDetailChange={handleDroneDetail}
                    onMarkPlace={markPlace}
                    onShareView={(input) => void shareLiveView(input)}
                    onSendToParamedics={sendDetectionToParamedics}
                  />
                </>
              )}
            </div>
            <div className="left-panel-bottom">
              <span className="privacy-lock">
                <Icon name="shield" size={14} /> Incident-only access
              </span>
              {isOperator && (
                <button className="text-button" type="button" onClick={() => setAlertOpen(true)}>
                  Preview urgent alert
                </button>
              )}
              {(isCurrentOwner || isOperator) && (
                <button
                  className="text-button"
                  type="button"
                  aria-expanded={debugStatsOpen}
                  onClick={() => setDebugStatsOpen((open) => !open)}
                >
                  Network debug
                </button>
              )}
            </div>
            {(isCurrentOwner || isOperator) && debugStatsOpen && (
              <RealtimeDebugPanel incidentId={incidentId} sessionToken={incidentSessionToken} />
            )}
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
              <IncidentMap
                siteId={incident.siteId}
                incidentId={incident.id}
                sessionToken={incidentSessionToken}
                location={incident.location}
                onMapVisible={markMapVisible}
                viewerRole={selfParticipant?.role}
                viewerParticipantId={selfParticipant?.id}
                teams={(stateQuery.data?.teams ?? []).map((team) => team.name)}
                participantNames={Object.fromEntries(
                  (stateQuery.data?.participants ?? []).map((participant) => [
                    participant.id,
                    participant.displayName,
                  ]),
                )}
                onSubmitAnnotation={async (draft) => {
                  if (!incidentSessionToken) {
                    return { ok: false as const, message: 'Join the incident to draw on the map.' };
                  }
                  try {
                    const created = await createAnnotation(
                      incident.id,
                      incidentSessionToken,
                      draft,
                    );
                    addToast(
                      `${created.annotation.callsign ?? ''} ${created.annotation.label} added to the map.`.trim(),
                      'success',
                    );
                    return { ok: true as const };
                  } catch (error) {
                    const overlap =
                      error instanceof ApiError &&
                      typeof error.body === 'object' &&
                      error.body !== null &&
                      'overlap' in error.body
                        ? (error.body as { overlap: { overlap: number[][][][] } }).overlap.overlap
                        : undefined;
                    return {
                      ok: false as const,
                      message:
                        error instanceof Error ? error.message : 'Could not save to the map.',
                      ...(overlap ? { overlap } : {}),
                    };
                  }
                }}
                onSetWind={async (wind) => {
                  if (!incidentSessionToken) return 'Join the incident first.';
                  try {
                    await setIncidentWind(incident.id, incidentSessionToken, wind);
                    return null;
                  } catch (error) {
                    return error instanceof Error ? error.message : 'Could not set the wind.';
                  }
                }}
                onDiscussAnnotation={({ callsign, label }) => {
                  setMessagePrefill({
                    text: callsign ? `#${callsign} ` : `${label}: `,
                    token: Date.now(),
                  });
                  setActiveTab('Messages');
                  setSheetLevel(2);
                }}
                people={buildMapPeople(
                  stateQuery.data?.participants,
                  realtimeParticipants,
                  presenceMeta,
                )}
                viewerPosition={
                  selfParticipant
                    ? (realtimeParticipants[selfParticipant.id]?.position ?? null)
                    : null
                }
                onMessagePerson={(participantId) => {
                  const target = realtimeParticipants[participantId];
                  setMessagePrefill({
                    text: `@${target?.displayName ?? 'responder'} `,
                    token: Date.now(),
                  });
                  setActiveTab('Messages');
                  setSheetLevel(2);
                }}
                onOpenLiveView={setViewingShareId}
                onRequestLiveView={(participantId) => {
                  const target = realtimeParticipants[participantId];
                  void realtimeClientRef.current?.sendCommand('live_share.request', {
                    participantId,
                  });
                  addToast(
                    `Asked ${target?.displayName ?? 'them'} to show you their camera.`,
                    'success',
                  );
                }}
                onAskDroneWatch={(participantId) => {
                  const target = realtimeParticipants[participantId];
                  askDrone({
                    kind: 'follow',
                    target: { participantId },
                    note: `Watch over ${target?.displayName ?? 'this responder'}`,
                  });
                }}
                {...(droneTeam ? { requestTargets } : {})}
                dronePositions={Object.values(realtimeDrones).flatMap((drone) => {
                  if (!drone.attached || !drone.position) return [];
                  const linked = drone.status !== 'disconnected' && drone.status !== 'offline';
                  return [
                    {
                      id: drone.id,
                      name: drone.name,
                      lat: drone.position.lat,
                      lng: drone.position.lng,
                      headingDeg: drone.position.headingDeg ?? drone.camera?.headingDeg ?? 0,
                      altM: drone.camera?.altM,
                      capturedAt: drone.position.capturedAt,
                      receivedAt: drone.position.receivedAt,
                      cameraCapturedAt: drone.camera?.capturedAt,
                      cameraReceivedAt: drone.camera?.receivedAt,
                      sourceConnected: linked,
                      isLastKnown: !linked,
                      color: droneColor(drone.id),
                      trail: droneTrails[drone.id],
                      footprint: footprintForMap(drone),
                    },
                  ];
                })}
                onSelectDrone={openDroneFromMap}
                onSendToParamedics={sendDetectionToParamedics}
                onMarkPlace={markPlace}
                onSharePoint={sharePoint}
                onAskDroneLook={askDroneToLook}
                onManualPosition={(position) => {
                  positionSharing.setManual(position);
                  setManualPlacementEnabled(false);
                  addToast('Your position is set by hand.', 'success');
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
                <LocationSharingCard
                  status={positionSharing.status}
                  isRemote={selfRole === 'remote'}
                  onShareGps={() => {
                    dismissLocationPrompt('shared');
                    positionSharing.shareGps();
                  }}
                  onStop={positionSharing.stop}
                  onPlaceManually={() => setManualPlacementEnabled((enabled) => !enabled)}
                />
                {manualPlacementEnabled && (
                  <span className="manual-location-hint">
                    Long-press (or right-click) the map and choose “I am here”.
                  </span>
                )}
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
              <FreshnessBadge state={connectionFreshness[connectionState]} compact />
              <span>{viewerOffline ? 'Offline — last known map' : 'Map data current'}</span>
            </div>
          </section>

          <aside
            className="workspace-panel right-panel"
            aria-label="Incident messages and timeline"
          >
            <MessagesPanel
              canSendUrgent={canManageInvites}
              onSendMessage={sendQuickMessage}
              viewerParticipantId={selfParticipant?.id}
              prefill={messagePrefill}
            />
            <PanelDivider />
            {!phoneWidth && (
              <FeedPanel
                handoverAnnouncement={handoverAnnouncement}
                incidentId={incidentId}
                sessionToken={incidentSessionToken}
                {...(incident.siteId ? { siteId: incident.siteId } : {})}
                {...(selfParticipant?.id ? { viewerParticipantId: selfParticipant.id } : {})}
                onOpenLive={setViewingShareId}
                getClient={getRealtimeClient}
              />
            )}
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
              className={`bottom-sheet ${droneDetailOpen && activeTab === 'Drones' ? 'sheet-level-detail' : `sheet-level-${sheetLevel}`}`}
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
              {selfParticipant?.role === 'field' && (
                <FieldStatusBar onStatus={sendFieldStatus} onMayday={() => void sendMayday()} />
              )}
              <div className="sheet-heading">
                <div className="sheet-tabs" role="tablist" aria-label="Incident panels">
                  {tabs.map((tab) => (
                    <button
                      className={`sheet-tab ${activeTab === tab.name ? 'active' : ''}`}
                      key={tab.name}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.name}
                      onClick={() => {
                        setActiveTab(tab.name);
                        if (tab.name !== 'Drones') setDroneDetailOpen(false);
                      }}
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
                  droneTeam={droneTeam}
                  handoverAnnouncement={handoverAnnouncement}
                  participants={stateQuery.data?.participants}
                  teams={stateQuery.data?.teams}
                  drones={dronesQuery.data?.drones ?? []}
                  incidentId={incidentId}
                  incidentLocation={incident.location}
                  siteId={incident.siteId}
                  viewerParticipantId={selfParticipant?.id}
                  sessionToken={incidentSessionToken}
                  canSendUrgent={canManageInvites}
                  onSendMessage={sendQuickMessage}
                  onRequestStill={requestDroneStill}
                  focusRequest={droneFocus}
                  onDroneDetailChange={handleDroneDetail}
                  onMarkPlace={markPlace}
                  onShareView={(input) => void shareLiveView(input)}
                  onSendToParamedics={sendDetectionToParamedics}
                  messagePrefill={messagePrefill}
                  onOpenLive={setViewingShareId}
                  getClient={getRealtimeClient}
                />
              </div>
            </section>
            <PhotoUploadsTray
              jobs={photoJobs}
              onDismiss={(clientId) => uploader.dismiss(clientId)}
            />
            {photoOpen && (
              <PhotoComposer
                incidentId={incidentId}
                {...(incident.siteId ? { siteId: incident.siteId } : {})}
                sessionToken={incidentSessionToken}
                {...(selfParticipant?.id ? { selfParticipantId: selfParticipant.id } : {})}
                teams={photoTeams}
                uploader={uploader}
                onClose={() => setPhotoOpen(false)}
              />
            )}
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
            <FreshnessBadge state={connectionFreshness[connectionState]} compact />
            <span>{viewerOffline ? 'Offline mode' : 'Last synced just now'}</span>
          </div>
        )}

        {alertOpen && (
          <FullScreenAlert incidentTitle={incident.title} onClose={() => setAlertOpen(false)} />
        )}
        <UrgentTakeover
          {...(selfParticipant?.id ? { selfParticipantId: selfParticipant.id } : {})}
          incidentTitle={incident.title}
          onSeen={(message) => {
            const at = Math.round(serverNow());
            void realtimeClientRef.current?.sendCommand('receipt.update', {
              messageId: message.id,
              deliveredAt: at,
              readAt: at,
            });
          }}
          onAcknowledge={(message) => {
            const at = Math.round(serverNow());
            void realtimeClientRef.current?.sendCommand('receipt.update', {
              messageId: message.id,
              deliveredAt: at,
              readAt: at,
              ackedAt: at,
            });
          }}
        />
        {canManageInvites && (
          <UrgentDeliveryPanel
            {...(selfParticipant?.id ? { selfParticipantId: selfParticipant.id } : {})}
            onResend={(messageId, participantIds) => {
              void realtimeClientRef.current?.sendCommand('message.resend', {
                messageId,
                ...(participantIds ? { participantIds } : {}),
              });
            }}
          />
        )}
        {endDialogOpen && (
          <div className="command-dialog-backdrop">
            <form
              className="command-dialog"
              aria-labelledby="end-incident-title"
              onSubmit={(event) => void submitEndIncident(event)}
            >
              <p className="eyebrow">CLOSE INCIDENT</p>
              <h2 id="end-incident-title">End this incident?</h2>
              <p>
                Everyone will be removed, all sessions and invites revoked, and participant access
                closed. The operator review remains available.
              </p>
              <label>
                Type END to confirm
                <input
                  autoFocus
                  autoComplete="off"
                  value={endConfirmation}
                  onChange={(event) => setEndConfirmation(event.target.value)}
                />
              </label>
              {commandError && <p className="command-dialog-error">{commandError}</p>}
              <div className="command-dialog-actions">
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => setEndDialogOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="button button-danger"
                  disabled={endConfirmation !== 'END' || commandBusy}
                >
                  {commandBusy ? 'Closing…' : 'End incident'}
                </button>
              </div>
            </form>
          </div>
        )}
        {handoverDialogOpen && (
          <div className="command-dialog-backdrop">
            <form
              className="command-dialog"
              aria-labelledby="handover-title"
              onSubmit={(event) => void submitHandover(event)}
            >
              <p className="eyebrow">SHIFT CHANGE</p>
              <h2 id="handover-title">Hand over command</h2>
              <p>The recipient must accept before ownership transfers.</p>
              <label>
                Choose the next commander
                <select
                  required
                  value={handoverTarget}
                  onChange={(event) => setHandoverTarget(event.target.value)}
                >
                  <option value="">Select a person</option>
                  {(stateQuery.data?.participants ?? [])
                    .filter(
                      (participant) =>
                        participant.id !== incident.ownerParticipantId &&
                        participant.leftAt === null,
                    )
                    .map((participant) => (
                      <option key={participant.id} value={participant.id}>
                        {participant.displayName} · {participant.organization}
                      </option>
                    ))}
                  <option value="__new_commander__">Invite a new day commander</option>
                </select>
              </label>
              <label>
                Handover note
                <textarea
                  required
                  value={handoverNote}
                  onChange={(event) => setHandoverNote(event.target.value)}
                />
              </label>
              {handoverInvite && (
                <div className="handover-invite-result">
                  <strong>Single-use day commander invite</strong>
                  <p>{handoverInvite.url}</p>
                  <p>Radio code: {handoverInvite.code}</p>
                </div>
              )}
              {commandError && <p className="command-dialog-error">{commandError}</p>}
              <div className="command-dialog-actions">
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => setHandoverDialogOpen(false)}
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={!handoverTarget || commandBusy}
                >
                  {commandBusy ? 'Sending…' : 'Send handover'}
                </button>
              </div>
            </form>
          </div>
        )}
        {inviteSheetOpen && canManageInvites && (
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
    </MessagingContext.Provider>
  );
}
