import {
  bearingDeg,
  computeFreshness,
  formatAgeWords,
  haversineMeters,
  type FreshnessState,
} from '@lir/shared';
import type { MapFeature } from './featureDiff';

/** One on-scene participant as the map draws them. */
export interface MapPerson {
  id: string;
  displayName: string;
  organization: string;
  role: string;
  team?: string;
  lat: number;
  lng: number;
  source: 'gps' | 'manual';
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  capturedAt: number;
  receivedAt: number;
  /** False once presence says the phone has gone (socket closed, heartbeats stopped). */
  sourceConnected: boolean;
  lastSeenAt?: number;
  battery?: number;
  networkType?: string;
}

export type OrgKey = 'fire' | 'police' | 'paramedics' | 'utility' | 'site' | 'other';

export const ORG_COLORS: Record<OrgKey, string> = {
  fire: '#ef4444',
  police: '#3b82f6',
  paramedics: '#22c55e',
  utility: '#eab308',
  site: '#a855f7',
  other: '#94a3b8',
};

export const ORG_LABELS: Record<OrgKey, string> = {
  fire: 'Fire',
  police: 'Police',
  paramedics: 'Paramedics',
  utility: 'Utility',
  site: 'Site staff',
  other: 'Other',
};

const DISCONNECTED_COLOR = '#64748b';
const ACCURACY_CIRCLE_MIN_M = 20;
const MOVING_SPEED_MPS = 0.5;
export const CLUSTER_BELOW_ZOOM = 15;

export function orgKey(organization: string | undefined): OrgKey {
  const value = (organization ?? '').trim().toLowerCase();
  if (/fire|brigade|rescue/.test(value)) return 'fire';
  if (/police|sheriff|law/.test(value)) return 'police';
  if (/paramedic|ems|ambulance|medic|health/.test(value)) return 'paramedics';
  if (/utility|utilities|gas|power|water|electric/.test(value)) return 'utility';
  if (/site|plant|staff|facility/.test(value)) return 'site';
  return 'other';
}

export function orgColor(organization: string | undefined): string {
  return ORG_COLORS[orgKey(organization)];
}

/** Two-letter initials, or a short team code like "C1" for "Crew 1" when the team is known. */
export function markerCode(person: Pick<MapPerson, 'displayName' | 'team'>): string {
  if (person.team) {
    const words = person.team.trim().split(/\s+/);
    const digits = person.team.match(/\d+/)?.[0];
    if (digits && words[0]) return `${words[0][0]!.toUpperCase()}${digits}`.slice(0, 3);
  }
  const parts = person.displayName.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

export interface PersonFreshness {
  state: FreshnessState;
  ageMs: number;
  /** "3 min" for stale; "last seen 02:41 here" for disconnected; empty while live or delayed. */
  tag: string;
}

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function personFreshness(
  person: MapPerson,
  now: number,
  viewerConnected: boolean,
): PersonFreshness {
  const result = computeFreshness({
    kind: 'participantPosition',
    capturedAt: person.capturedAt,
    receivedAt: person.receivedAt,
    now,
    sourceConnected: person.sourceConnected,
    viewerConnected,
    exists: true,
  });
  const ageMs = result.ageMs ?? 0;
  if (result.state === 'disconnected') {
    return {
      state: 'disconnected',
      ageMs,
      tag: `last seen ${clockTime(person.lastSeenAt ?? person.capturedAt)} here`,
    };
  }
  if (result.state === 'stale') return { state: 'stale', ageMs, tag: formatAgeWords(ageMs) };
  return { state: result.state, ageMs, tag: '' };
}

export function isMoving(person: Pick<MapPerson, 'speedMps' | 'headingDeg'>): boolean {
  return person.headingDeg !== undefined && (person.speedMps ?? 0) > MOVING_SPEED_MPS;
}

export function personFeatures(
  people: readonly MapPerson[],
  now: number,
  viewerConnected: boolean,
): { people: MapFeature[]; accuracy: MapFeature[] } {
  const markers: MapFeature[] = [];
  const accuracy: MapFeature[] = [];
  for (const person of people) {
    const freshness = personFreshness(person, now, viewerConnected);
    const manual = person.source === 'manual';
    const color = freshness.state === 'disconnected' ? DISCONNECTED_COLOR : orgColor(person.organization);
    const setAgo = manual ? ` · set by hand ${formatAgeWords(now - person.capturedAt)} ago` : '';
    markers.push({
      id: person.id,
      geometry: { type: 'Point', coordinates: [person.lng, person.lat] },
      properties: {
        participantId: person.id,
        label: `${person.displayName}${setAgo}`,
        code: markerCode(person),
        color,
        org: orgKey(person.organization),
        team: person.team ?? '',
        manual: manual ? 1 : 0,
        freshness: freshness.state,
        tag: freshness.tag,
        heading: isMoving(person) ? Math.round(person.headingDeg ?? 0) : -1,
      },
      freshness: freshness.state,
    });
    if (person.accuracyM !== undefined && person.accuracyM > ACCURACY_CIRCLE_MIN_M && !manual) {
      accuracy.push({
        id: `accuracy:${person.id}`,
        geometry: { type: 'Polygon', coordinates: [circleRing(person.lng, person.lat, person.accuracyM)] },
        properties: { participantId: person.id, color, accuracyM: Math.round(person.accuracyM) },
      });
    }
  }
  return { people: markers, accuracy };
}

export interface TeamCluster {
  team: string;
  count: number;
  lat: number;
  lng: number;
  warning: boolean;
  memberIds: string[];
}

/** At low zoom, team members collapse into one bubble per team ("Crew 1 · 4"). */
export function clusterTeams(
  people: readonly MapPerson[],
  now: number,
  viewerConnected: boolean,
): { clusters: TeamCluster[]; loose: MapPerson[] } {
  const byTeam = new Map<string, MapPerson[]>();
  const loose: MapPerson[] = [];
  for (const person of people) {
    if (!person.team) {
      loose.push(person);
      continue;
    }
    const members = byTeam.get(person.team) ?? [];
    members.push(person);
    byTeam.set(person.team, members);
  }
  const clusters: TeamCluster[] = [];
  for (const [team, members] of byTeam) {
    if (members.length < 2) {
      loose.push(...members);
      continue;
    }
    clusters.push({
      team,
      count: members.length,
      lat: members.reduce((sum, member) => sum + member.lat, 0) / members.length,
      lng: members.reduce((sum, member) => sum + member.lng, 0) / members.length,
      warning: members.some(
        (member) => personFreshness(member, now, viewerConnected).state !== 'live',
      ),
      memberIds: members.map((member) => member.id),
    });
  }
  return { clusters, loose };
}

export function clusterFeatures(clusters: readonly TeamCluster[]): MapFeature[] {
  return clusters.map((cluster) => ({
    id: `team:${cluster.team}`,
    geometry: { type: 'Point', coordinates: [cluster.lng, cluster.lat] },
    properties: {
      team: cluster.team,
      label: `${cluster.team} · ${cluster.count}`,
      count: cluster.count,
      warning: cluster.warning ? 1 : 0,
    },
  }));
}

export interface PeopleFilter {
  orgs: OrgKey[];
  teams: string[];
  onlyNotLive: boolean;
}

export const EMPTY_PEOPLE_FILTER: PeopleFilter = { orgs: [], teams: [], onlyNotLive: false };

export function filterPeople(
  people: readonly MapPerson[],
  filter: PeopleFilter,
  now: number,
  viewerConnected: boolean,
): MapPerson[] {
  return people.filter((person) => {
    if (filter.orgs.length > 0 && !filter.orgs.includes(orgKey(person.organization))) return false;
    if (filter.teams.length > 0 && !(person.team && filter.teams.includes(person.team))) return false;
    if (filter.onlyNotLive && personFreshness(person, now, viewerConnected).state === 'live') {
      return false;
    }
    return true;
  });
}

export interface FindResult {
  kind: 'person' | 'team' | 'org';
  label: string;
  lat: number;
  lng: number;
  participantId?: string;
}

/** Match a name, team or organisation and return where to fly. */
export function findOnMap(people: readonly MapPerson[], query: string): FindResult[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const results: FindResult[] = [];
  for (const person of people) {
    if (person.displayName.toLowerCase().includes(needle)) {
      results.push({
        kind: 'person',
        label: `${person.displayName} · ${person.organization || 'Other'}`,
        lat: person.lat,
        lng: person.lng,
        participantId: person.id,
      });
    }
  }
  const grouped = (key: (person: MapPerson) => string | undefined, kind: 'team' | 'org') => {
    const groups = new Map<string, MapPerson[]>();
    for (const person of people) {
      const value = key(person);
      if (!value || !value.toLowerCase().includes(needle)) continue;
      groups.set(value, [...(groups.get(value) ?? []), person]);
    }
    for (const [value, members] of groups) {
      results.push({
        kind,
        label: `${value} · ${members.length}`,
        lat: members.reduce((sum, member) => sum + member.lat, 0) / members.length,
        lng: members.reduce((sum, member) => sum + member.lng, 0) / members.length,
      });
    }
  };
  grouped((person) => person.team, 'team');
  grouped((person) => person.organization, 'org');
  return results.slice(0, 8);
}

export function distanceAndBearing(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): { distanceM: number; bearingDeg: number; compass: string } {
  const distanceM = haversineMeters(from, to);
  const bearing = bearingDeg(from, to);
  return { distanceM, bearingDeg: bearing, compass: compassPoint(bearing) };
}

export function compassPoint(bearing: number): string {
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return points[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

export function formatDistance(distanceM: number): string {
  return distanceM < 1_000 ? `${Math.round(distanceM)} m` : `${(distanceM / 1_000).toFixed(1)} km`;
}

function circleRing(lng: number, lat: number, radiusM: number): [number, number][] {
  const ring: [number, number][] = [];
  const latScale = radiusM / 111_320;
  const lngScale = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let step = 0; step <= 32; step += 1) {
    const angle = (step / 32) * Math.PI * 2;
    ring.push([lng + Math.sin(angle) * lngScale, lat + Math.cos(angle) * latScale]);
  }
  return ring;
}
