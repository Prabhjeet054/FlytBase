const API_BASE_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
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
    credentials: 'include',
    headers,
  });
  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    try {
      const body = (await response.json()) as ApiErrorBody;
      if (body.message) message = body.message;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    throw new ApiError(message, response.status);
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

export function getIncidentSessionToken(incidentId: string): string | null {
  if (typeof window === 'undefined') return null;
  return window.sessionStorage.getItem(`incident-session:${incidentId}`);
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
  input: { label?: string },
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

export function revokeIncidentInvite(incidentId: string, inviteId: string, sessionToken: string) {
  return request<{ revoked: true }>(
    `/api/incidents/${encodeURIComponent(incidentId)}/invites/${encodeURIComponent(inviteId)}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${sessionToken}` },
    },
  );
}

export function joinIncident(input: {
  token?: string;
  code?: string;
  displayName: string;
  organization?: string;
}) {
  return request<{
    incident: IncidentSummary;
    participant: { id: string; displayName: string; role: string };
    sessionToken: string;
    serverTime: number;
  }>('/api/join', {
    method: 'POST',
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
