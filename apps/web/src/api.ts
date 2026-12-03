import type { Annotation, IncidentEvent, MediaRef } from '@lir/shared';

export const API_BASE_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3001').replace(
  /\/$/,
  '',
);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The parsed error body, for errors that carry more than a message. */
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface IncidentSummary {
  id: string;
  title: string;
  type: string;
  status: 'active' | 'ended';
  createdAt: number;
  endedAt?: number;
  ownerParticipantId: string;
  location: LatLng;
  siteId?: string;
}

export interface SiteSummary {
  id: string;
  name: string;
  center: LatLng;
}

export type GeoPosition = [number, number];
export type SiteGeometry =
  | { type: 'Point'; coordinates: GeoPosition }
  | { type: 'LineString'; coordinates: GeoPosition[] }
  | { type: 'Polygon'; coordinates: GeoPosition[][] };

export interface SiteFeature {
  type: 'Feature';
  properties: {
    label: string;
    category: string;
    labelPosition?: GeoPosition;
    labelOffset?: [number, number];
  };
  geometry: SiteGeometry;
}

export interface SiteFeatureCollection {
  type: 'FeatureCollection';
  id: string;
  properties: { name: string; center: LatLng };
  bbox: [number, number, number, number];
  features: SiteFeature[];
}

export interface IncidentInvite {
  id: string;
  label: string;
  defaultRole: string;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  maxUses: number | null;
  uses: number;
}

export interface CreatedIncidentInvite {
  invite: IncidentInvite;
  url: string;
  code: string;
  codeUrl: string;
  serverTime: number;
}

export interface PendingHandover {
  id: string;
  note: string;
  createdAt: number;
  fromParticipantId: string;
  fromDisplayName: string;
}

export interface IncidentReview {
  incident: IncidentSummary;
  events: IncidentEvent[];
  participantCount: number;
  teamCount: number;
  participants: Array<{
    id: string;
    displayName: string;
    organization: string;
    role: string;
  }>;
  serverTime: number;
}

export interface JoinPreview {
  incident: Pick<IncidentSummary, 'id' | 'title' | 'type'>;
  inviterOrganization: string;
}

export interface IncidentStateParticipant {
  id: string;
  displayName: string;
  organization: string;
  role: string;
  team?: string;
  joinedAt: number;
  leftAt: number | null;
  presenceStatus: 'connected' | 'disconnected';
  lastHeartbeatAt: number | null;
  batteryPercent: number | null;
  deviceKind: 'phone' | 'tablet' | 'desktop';
  lastSeenAt: number;
  joinMs: number | null;
  position: {
    lat: number;
    lng: number;
    source: 'gps' | 'manual';
    recordedAt: number;
  } | null;
  isSelf: boolean;
}

export interface IncidentTeam {
  name: string;
  capacity: number;
}

export interface IncidentDrone {
  id: string;
  name: string;
  model: string;
  source: string;
  capabilities: string[];
  status: string;
  lastTelemetryAt: number;
  attachedAt: number;
}

interface ApiErrorBody {
  message?: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    cache: 'no-store',
    credentials: 'include',
    headers,
  });
  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    let parsed: unknown;
    try {
      const body = (await response.json()) as ApiErrorBody;
      parsed = body;
      if (body.message) message = body.message;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    throw new ApiError(message, response.status, parsed);
  }
  return (await response.json()) as T;
}

export function loginOperator(passcode: string) {
  return request<{ operator: { displayName: string } }>('/api/ops/login', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
}

export function getOperatorSession() {
  return request<{ operator: { displayName: string } }>('/api/ops/session');
}

export function getOperatorIncidents() {
  return request<{
    incidents: IncidentSummary[];
    operator: { displayName: string };
    serverTime: number;
  }>('/api/ops/incidents');
}

export function createOperatorIncident(input: {
  title: string;
  type: string;
  location: LatLng;
  siteId?: string;
}) {
  return request<{
    incident: IncidentSummary;
    ownerSessionToken: string;
    serverTime: number;
  }>('/api/ops/incidents', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function storeIncidentSessionToken(incidentId: string, token: string) {
  if (typeof window !== 'undefined') {
    window.sessionStorage.setItem(`incident-session:${incidentId}`, token);
  }
}

export function storeParticipantSessionToken(incidentId: string, token: string) {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(`incident-session:${incidentId}`, token);
    window.localStorage.setItem('last-incident-session-token', token);
    window.sessionStorage.setItem(`incident-session:${incidentId}`, token);
  }
}

export function getIncidentSessionToken(incidentId: string): string | null {
  if (typeof window === 'undefined') return null;
  return (
    window.sessionStorage.getItem(`incident-session:${incidentId}`) ??
    window.localStorage.getItem(`incident-session:${incidentId}`)
  );
}

export function getLastIncidentSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem('last-incident-session-token');
}

export function getIncidentInvites(incidentId: string, sessionToken: string) {
  return request<{ invites: IncidentInvite[]; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/invites`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export function createIncidentInvite(
  incidentId: string,
  sessionToken: string,
  input: { label?: string; maxUses?: number; defaultRole?: string },
) {
  return request<CreatedIncidentInvite>(
    `/api/incidents/${encodeURIComponent(incidentId)}/invites`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify(input),
    },
  );
}

export function endIncident(incidentId: string, sessionToken: string) {
  return request<{ incident: IncidentSummary; closedBy: string }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/end`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ confirmation: 'END' }),
    },
  );
}

export function createHandover(
  incidentId: string,
  sessionToken: string,
  input: { note: string; targetParticipantId?: string; targetInviteId?: string },
) {
  return request<{ handover: { id: string; note: string; createdAt: number } }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/handovers`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify(input),
    },
  );
}

export function getPendingHandover(incidentId: string, sessionToken: string) {
  return request<{ handover: PendingHandover | null }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/handovers/pending`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export function acceptHandover(incidentId: string, handoverId: string, sessionToken: string) {
  return request<{ accepted: true; transferredAt: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/handovers/${encodeURIComponent(handoverId)}/accept`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({}),
    },
  );
}

export function getIncidentReview(incidentId: string) {
  return request<IncidentReview>(`/api/ops/incidents/${encodeURIComponent(incidentId)}/review`);
}

export function revokeIncidentInvite(incidentId: string, inviteId: string, sessionToken: string) {
  return request<{ revoked: true }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/invites/${encodeURIComponent(inviteId)}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${sessionToken}` },
    },
  );
}

export function previewIncidentJoin(
  input: { token?: string; code?: string },
  sessionToken?: string | null,
) {
  return request<JoinPreview>('/api/join/preview', {
    method: 'POST',
    ...(sessionToken ? { headers: { authorization: `Bearer ${sessionToken}` } } : {}),
    body: JSON.stringify(input),
  });
}

export function joinIncident(
  input: {
    token?: string;
    code?: string;
    displayName: string;
    organization?: string;
    role: 'field' | 'remote';
    team?: string;
    deviceKind: 'phone' | 'tablet' | 'desktop';
    phone?: string;
  },
  existingSessionToken?: string | null,
) {
  return request<{
    incident: IncidentSummary;
    participant: {
      id: string;
      displayName: string;
      role: string;
      team?: string;
    };
    sessionToken: string;
    rejoined: boolean;
    serverTime: number;
  }>('/api/join', {
    method: 'POST',
    ...(existingSessionToken
      ? { headers: { authorization: `Bearer ${existingSessionToken}` } }
      : {}),
    body: JSON.stringify(input),
  });
}

export function getOperatorIncident(id: string) {
  return request<{ incident: IncidentSummary; serverTime: number }>(
    `/api/ops/incidents/${encodeURIComponent(id)}`,
  );
}

export function getParticipantIncident(id: string) {
  return request<{ incident: IncidentSummary; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(id)}`,
    {
      headers: {
        authorization: `Bearer ${getIncidentSessionToken(id) ?? ''}`,
      },
    },
  )
    .then((view) => {
      rememberIncidentView(id, view);
      return view;
    })
    .catch((error: unknown) => {
      const cached = recallIncidentView(id);
      if (cached && typeof navigator !== 'undefined' && navigator.onLine === false) return cached;
      throw error;
    });
}

function incidentViewKey(id: string): string {
  return `incident-view:${id}`;
}

function rememberIncidentView(
  id: string,
  view: { incident: IncidentSummary; serverTime: number },
): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(incidentViewKey(id), JSON.stringify(view));
}

function recallIncidentView(id: string): { incident: IncidentSummary; serverTime: number } | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(incidentViewKey(id));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { incident?: IncidentSummary; serverTime?: number };
    if (!parsed.incident || typeof parsed.incident.location?.lat !== 'number') return null;
    return { incident: parsed.incident, serverTime: parsed.serverTime ?? 0 };
  } catch {
    return null;
  }
}

export function getIncidentState(id: string, sessionToken: string) {
  return request<{
    incident: IncidentSummary;
    teams: IncidentTeam[];
    participants: IncidentStateParticipant[];
    serverTime: number;
  }>(`/api/incidents/${encodeURIComponent(id)}/state`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  });
}

export function getIncidentDrones(id: string, sessionToken: string) {
  return request<{ drones: IncidentDrone[]; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(id)}/drones`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export interface AvailableIncidentDrone {
  id: string;
  name: string;
  model: string;
  source: string;
  capabilities: string[];
  streams: Array<{
    streamId: string;
    kind: 'rgb' | 'thermal';
    width: number;
    height: number;
    fovHDeg: number;
    fovVDeg: number;
  }>;
  status: string;
  sourceConnected: boolean;
  linkLost: boolean;
  lastTelemetryAt: number;
  attached: boolean;
}

export function getAvailableIncidentDrones(id: string, sessionToken: string) {
  return request<{ drones: AvailableIncidentDrone[]; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(id)}/drones/available`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export function attachIncidentDrone(id: string, droneId: string, sessionToken: string) {
  return request<{ attached: true; drone: AvailableIncidentDrone }>(
    `/api/incidents/${encodeURIComponent(id)}/drones/${encodeURIComponent(droneId)}/attach`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({}),
    },
  );
}

export function detachIncidentDrone(id: string, droneId: string, sessionToken: string) {
  return request<{ attached: false; droneId: string }>(
    `/api/incidents/${encodeURIComponent(id)}/drones/${encodeURIComponent(droneId)}/detach`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({}),
    },
  );
}

export interface SocketSchedulerStat {
  socketId: string;
  incidentId: string;
  participantId: string;
  role: string;
  quality: 'good' | 'poor' | 'bad' | 'very_bad';
  downlinkMbps: number | null;
  rttMs: number | null;
  tickBudgetBytes: number;
  writeBufferLength: number;
  queuedBytesByPriority: Record<'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5', number>;
  queuedCountsByPriority: Record<'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5', number>;
  pendingP0Acks: number;
  droppedFrames: number;
  coalescedItems: number;
  sentItems: number;
  sentBytes: number;
  videoFramesSent: number;
  recentVideoFps: number;
  videoMode: '5fps' | '1fps' | 'thumbnail_5s' | 'paused';
}

export function startDroneStream(
  id: string,
  sessionToken: string,
  options?: { droneId?: string; name?: string; fps?: number; frameBytes?: number },
) {
  return request<{
    droneId: string;
    name: string;
    fps: number;
    frameBytes: number;
    started: boolean;
  }>(`/api/incidents/${encodeURIComponent(id)}/drones/stream/start`, {
    method: 'POST',
    headers: { authorization: `Bearer ${sessionToken}` },
    body: JSON.stringify(options ?? {}),
  });
}

export function stopDroneStream(id: string, sessionToken: string, droneId?: string) {
  return request<{ stopped: boolean }>(
    `/api/incidents/${encodeURIComponent(id)}/drones/stream/stop`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify(droneId ? { droneId } : {}),
    },
  );
}

export function getIncidentEvents(id: string, sessionToken: string) {
  return request<{ events: IncidentEvent[]; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(id)}/events`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export function getIncidentRealtimeStats(id: string, sessionToken: string) {
  return request<{ sockets: SocketSchedulerStat[]; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(id)}/realtime-stats`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export function recordParticipantJoinTime(id: string, sessionToken: string, joinMs: number) {
  return request<{ recorded: true }>(`/api/incidents/${encodeURIComponent(id)}/join-metric`, {
    method: 'POST',
    headers: { authorization: `Bearer ${sessionToken}` },
    body: JSON.stringify({ joinMs }),
  });
}

export function reportParticipantPosition(
  id: string,
  sessionToken: string,
  position: { lat: number; lng: number; accuracyM?: number; source: 'gps' | 'manual' },
) {
  return request<{ sampleId: string; recorded: true }>(
    `/api/incidents/${encodeURIComponent(id)}/positions`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ ...position, capturedAt: Date.now() }),
    },
  );
}

export function createAnnotation(
  incidentId: string,
  sessionToken: string,
  annotation: object,
) {
  return request<{ annotation: Annotation; seq: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/annotations`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify(annotation),
    },
  );
}

export function getMediaUrl(
  incidentId: string,
  mediaId: string,
  variant: 'original' | 'thumbnail',
  sessionToken: string,
) {
  return request<{ url: string; expiresAt: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/media/${encodeURIComponent(mediaId)}/url?variant=${variant}`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  ).then((result) => ({ ...result, url: `${API_BASE_URL}${result.url}` }));
}

/** Upload a recorded voice note; returns the media reference to attach to a message. */
export function uploadVoiceNote(
  incidentId: string,
  recording: Blob,
  meta: { durationMs: number; capturedAt: number; waveform?: number[]; transcript?: string },
  sessionToken: string,
) {
  return request<{ media: MediaRef }>(`/api/incidents/${encodeURIComponent(incidentId)}/media/voice`, {
    method: 'POST',
    body: recording,
    headers: {
      authorization: `Bearer ${sessionToken}`,
      'content-type': (recording.type || 'audio/webm').split(';')[0]!,
      'x-voice-meta': encodeURIComponent(JSON.stringify(meta)),
    },
  });
}

export function markPhotoImportant(
  incidentId: string,
  mediaId: string,
  groups: readonly string[],
  sessionToken: string,
) {
  return request<{ recipients: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/media/${encodeURIComponent(mediaId)}/important`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ groups }),
    },
  );
}

export interface SectorCoverageRow {
  annotationId: string;
  callsign: string;
  label: string;
  team: string | null;
  status: 'unassigned' | 'assigned' | 'searching' | 'cleared' | 'needs_re_search';
  coverage: number;
  lastUpdate: number;
  coveredCells: Array<[number, number]>;
}

export function getSectorCoverage(incidentId: string, sessionToken: string) {
  return request<{ sectors: SectorCoverageRow[]; serverTime: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/sectors/coverage`,
    { headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export function setIncidentWind(
  incidentId: string,
  sessionToken: string,
  wind: { speedMps: number; fromDeg: number },
) {
  return request<{ wind: { speedMps: number; fromDeg: number; setAt: number } }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/wind`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify(wind),
    },
  );
}

export function removeAnnotation(incidentId: string, sessionToken: string, annotationId: string) {
  return request<{ removed: true }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/annotations/${encodeURIComponent(annotationId)}`,
    { method: 'DELETE', headers: { authorization: `Bearer ${sessionToken}` } },
  );
}

export type ParticipantRole = 'commander' | 'operator' | 'field' | 'remote' | 'observer';

export function createIncidentTeam(incidentId: string, sessionToken: string, name: string) {
  return request<{ team: { id: string; name: string; capacity: number } }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/teams`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ name }),
    },
  );
}

export function assignParticipantTeam(
  incidentId: string,
  participantId: string,
  sessionToken: string,
  team: string | null,
) {
  return request<{ participant: { id: string; team: string | null } }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/participants/${encodeURIComponent(participantId)}/team`,
    {
      method: 'PATCH',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ team }),
    },
  );
}

export function assignParticipantRole(
  incidentId: string,
  participantId: string,
  sessionToken: string,
  role: ParticipantRole,
) {
  return request<{ participant: { id: string; role: ParticipantRole } }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/participants/${encodeURIComponent(participantId)}/role`,
    {
      method: 'PATCH',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ role }),
    },
  );
}

export function removeIncidentParticipant(
  incidentId: string,
  participantId: string,
  sessionToken: string,
) {
  return request<{ removed: true }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/participants/${encodeURIComponent(participantId)}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${sessionToken}` },
    },
  );
}

export function leaveIncident(incidentId: string, sessionToken: string) {
  return request<{ left: true; leftAt: number }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/leave`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
    },
  );
}

export function getSites() {
  return request<{ sites: SiteSummary[] }>('/api/sites');
}

export function getSite(siteId: string, incidentId?: string, sessionToken?: string | null) {
  if (incidentId) {
    return request<SiteFeatureCollection>(
      `/api/incidents/${encodeURIComponent(incidentId)}/sites/${encodeURIComponent(siteId)}`,
      sessionToken ? { headers: { authorization: `Bearer ${sessionToken}` } } : undefined,
    );
  }
  return request<SiteFeatureCollection>(`/api/sites/${encodeURIComponent(siteId)}`);
}

export function shareDroneSnapshot(
  incidentId: string,
  sessionToken: string,
  body: {
    droneId: string;
    streamKind: 'rgb' | 'thermal';
    capturedAt: number;
    jpegBase64: string;
    lat: number;
    lng: number;
    headingDeg?: number;
    caption: string;
    footprint?: LatLng[];
    pose?: {
      lat: number;
      lng: number;
      altM: number;
      headingDeg: number;
      gimbalPitchDeg: number;
      gimbalYawDeg: number;
      fovHDeg: number;
      fovVDeg: number;
      zoom: number;
      streamKind?: 'rgb' | 'thermal';
    } | null;
  },
) {
  const { pose: rawPose, ...rest } = body;
  const pose = rawPose
    ? { ...rawPose, streamKind: rawPose.streamKind ?? body.streamKind }
    : undefined;
  return request<{ mediaId: string; messageId: string }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/snapshots`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ ...rest, ...(pose ? { pose } : {}) }),
    },
  );
}
