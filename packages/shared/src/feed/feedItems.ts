import type { IncidentEvent } from '../schemas/incident-event.js';
import { annotationCentre } from '../annotations/centre.js';
import { droneRequestStatusText, requestTargetLabel } from '../droneRequests/requests.js';
import { callsignRefs, eventVisibleTo } from '../messaging/audience.js';
import type { IncidentState } from '../state/types.js';

export const FEED_FILTERS = ['all', 'orders', 'hazards', 'media', 'drone', 'people'] as const;
export type FeedFilter = (typeof FEED_FILTERS)[number];
export const FEED_FILTER_LABELS: Record<FeedFilter, string> = {
  all: 'All',
  orders: 'Orders',
  hazards: 'Hazards',
  media: 'Media',
  drone: 'Drone',
  people: 'People',
};

/** The event types that can become feed items (the rest is telemetry, receipts, presence). */
export const FEED_EVENT_TYPES = [
  'message.sent',
  'media.shared',
  'live_share.started',
  'live_share.stopped',
  'annotation.created',
  'annotation.updated',
  'annotation.removed',
  'drone.event',
  'drone.registered',
  'alert.raised',
  'participant.joined',
  'participant.left',
  'ownership.transferred',
  'drone_request.created',
  'drone_request.updated',
  'incident.created',
  'incident.ended',
] as const;

export type FeedKind =
  | 'message'
  | 'order'
  | 'photo'
  | 'voice'
  | 'snapshot'
  | 'live'
  | 'annotation'
  | 'zone'
  | 'drone'
  | 'detection'
  | 'alert'
  | 'person'
  | 'command'
  | 'request'
  | 'incident';

export interface FeedItem {
  /** Stable per subject, so a later event about the same thing replaces the earlier item. */
  id: string;
  seq: number;
  at: number;
  kind: FeedKind;
  categories: Exclude<FeedFilter, 'all'>[];
  important: boolean;
  title: string;
  detail?: string;
  actorId?: string;
  actorName: string;
  actorOrg?: string;
  lat?: number;
  lng?: number;
  annotationId?: string;
  droneId?: string;
  mediaId?: string;
  /** Lower-cased text for search: title, detail, names, callsigns. */
  search: string;
}

export { annotationCentre };

const HAZARD_CATEGORIES = new Set(['hazard', 'no_go']);

function humanize(value: string): string {
  const text = value.replace(/[._]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function clip(text: string, max = 200): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function who(state: IncidentState, id: string | undefined): { name: string; org?: string } {
  if (!id) return { name: 'System' };
  const participant = state.participants[id];
  if (participant) return { name: participant.displayName, org: participant.organization };
  const drone = state.drones[id];
  if (drone) return { name: drone.name, org: 'Drone' };
  return { name: id === 'system' || id.length < 20 ? 'System' : 'Someone' };
}

function item(
  state: IncidentState,
  event: IncidentEvent,
  fields: Omit<FeedItem, 'seq' | 'at' | 'actorName' | 'actorOrg' | 'search' | 'id'> & {
    id?: string;
    actorId?: string;
  },
): FeedItem {
  const actorId =
    fields.actorId ?? (event.actor.kind === 'participant' ? event.actor.id : undefined);
  const actor = who(state, actorId ?? event.actor.id);
  const annotation = fields.annotationId ? state.annotations[fields.annotationId] : undefined;
  const result: FeedItem = {
    ...fields,
    id: fields.id ?? `seq:${event.seq}`,
    seq: event.seq,
    at: event.occurredAt,
    actorName: actor.name,
    ...(actor.org ? { actorOrg: actor.org } : {}),
    ...(actorId ? { actorId } : {}),
    search: '',
  };
  result.search = [
    result.title,
    result.detail,
    actor.name,
    actor.org,
    annotation?.callsign,
    annotation?.label,
    annotation?.structureRef,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return result;
}

/**
 * The feed item for one event, as this viewer may see it, or null for events
 * that are not shown (receipts, telemetry, positions, presence blips, drone
 * keyframes). Used by both the live feed and review so they are identical.
 */
export function feedItemFor(
  event: IncidentEvent,
  state: IncidentState,
  viewerId?: string,
): FeedItem | null {
  if (!eventVisibleTo(event, viewerId)) return null;
  switch (event.type) {
    case 'message.sent': {
      const message = event.payload;
      const order = message.priority === 'urgent' && message.requiresAck;
      const voice = message.attachments.find((media) => media.kind === 'voice');
      const photo = message.attachments.find((media) => media.kind !== 'voice');
      const referenced = callsignRefs(message.body)
        .map((callsign) =>
          Object.values(state.annotations).find((annotation) => annotation.callsign === callsign),
        )
        .find(Boolean);
      // A shared snapshot posts a message carrying the media: one feed item for both.
      return item(state, event, {
        id: !voice && photo ? `media:${photo.id}` : `message:${message.id}`,
        actorId: message.from,
        kind: order
          ? 'order'
          : voice
            ? 'voice'
            : photo
              ? photo.kind === 'photo'
                ? 'photo'
                : 'snapshot'
              : 'message',
        categories: order ? ['orders'] : voice || photo ? ['media'] : [],
        important: order || message.priority === 'urgent',
        title: clip(message.tag === 'mayday' ? message.body : (voice?.transcript ?? message.body)),
        ...(message.audience.type !== 'all'
          ? { detail: `To ${message.audienceLabel ?? 'a group'}` }
          : {}),
        ...(message.context?.lat !== undefined && message.context.lng !== undefined
          ? { lat: message.context.lat, lng: message.context.lng }
          : {}),
        ...(message.context?.droneId ? { droneId: message.context.droneId } : {}),
        ...(referenced ? { annotationId: referenced.id } : {}),
        ...((voice ?? photo) ? { mediaId: (voice ?? photo)!.id } : {}),
      });
    }
    case 'media.shared': {
      const { media, sharedBy, caption } = event.payload;
      // Drone and phone keyframes are review material, not feed items.
      if (media.kind === 'snapshot' && !caption) return null;
      const fromDrone = Boolean(state.drones[sharedBy]);
      return item(state, event, {
        id: `media:${media.id}`,
        actorId: sharedBy,
        kind: media.kind === 'photo' ? 'photo' : 'snapshot',
        categories: fromDrone ? ['media', 'drone'] : ['media'],
        important: media.important === true,
        title: clip(
          caption ??
            media.caption ??
            (media.kind === 'photo'
              ? `Photo${media.nearestFeature ? ` near ${media.nearestFeature}` : ''}`
              : 'Drone view'),
        ),
        ...(media.tags?.length ? { detail: media.tags.join(', ') } : {}),
        ...(media.lat !== undefined && media.lng !== undefined
          ? { lat: media.lat, lng: media.lng }
          : {}),
        ...(fromDrone ? { droneId: sharedBy } : {}),
        mediaId: media.id,
      });
    }
    case 'live_share.started':
      return item(state, event, {
        id: `live:${event.payload.shareId}`,
        actorId: event.payload.participantId,
        kind: 'live',
        categories: ['media'],
        important: false,
        title: `LIVE from ${who(state, event.payload.participantId).name}`,
        ...(state.participants[event.payload.participantId]?.position
          ? {
              lat: state.participants[event.payload.participantId]!.position!.lat,
              lng: state.participants[event.payload.participantId]!.position!.lng,
            }
          : {}),
      });
    case 'live_share.stopped': {
      const sharer = state.liveShares[event.payload.shareId]?.participantId;
      return item(state, event, {
        id: `live:${event.payload.shareId}`,
        ...(sharer ? { actorId: sharer } : {}),
        kind: 'live',
        categories: ['media'],
        important: false,
        title: `Live view from ${who(state, sharer).name} ended`,
      });
    }
    case 'annotation.created':
    case 'annotation.updated':
    case 'annotation.removed': {
      const id =
        event.type === 'annotation.removed' ? event.payload.annotationId : event.payload.id;
      const annotation =
        event.type === 'annotation.removed'
          ? state.annotations[id]
          : { ...state.annotations[id], ...event.payload };
      if (!annotation?.geometry) return null;
      const hazard = HAZARD_CATEGORIES.has(annotation.category);
      const verb =
        event.type === 'annotation.created'
          ? 'added'
          : event.type === 'annotation.removed'
            ? 'removed'
            : 'changed';
      const centre = annotationCentre(annotation);
      const name = [annotation.callsign, annotation.label].filter(Boolean).join(' ');
      return item(state, event, {
        id: `annotation:${id}:${event.seq}`,
        actorId: annotation.createdBy,
        kind: hazard ? 'zone' : 'annotation',
        categories: hazard ? ['hazards'] : [],
        important: annotation.severity === 'critical' || annotation.category === 'no_go',
        title: `${name} ${verb}`,
        ...(annotation.note ? { detail: clip(annotation.note, 140) } : {}),
        lat: centre.lat,
        lng: centre.lng,
        annotationId: id,
      });
    }
    case 'drone.event': {
      const { droneId, name, detail, detection } = event.payload;
      const drone = who(state, droneId).name;
      if (detection) {
        return item(state, event, {
          actorId: droneId,
          kind: 'detection',
          categories: ['drone', 'hazards'],
          important: detection.confidence >= 0.8,
          title: `${drone}: ${humanize(detection.label)} detected (${detection.streamId}, ${Math.round(detection.confidence * 100)}%)`,
          lat: detection.lat,
          lng: detection.lng,
          droneId,
        });
      }
      return item(state, event, {
        actorId: droneId,
        kind: 'drone',
        categories: ['drone'],
        important: /rth|return|link|lost|critical|emergency/i.test(name),
        title: `${drone}: ${humanize(name)}${detail ? ` — ${detail}` : ''}`,
        droneId,
      });
    }
    case 'drone.registered':
      return item(state, event, {
        kind: 'drone',
        categories: ['drone'],
        important: false,
        title: `${event.payload.name} joined the incident`,
        droneId: event.payload.id,
      });
    case 'alert.raised': {
      const alert = event.payload;
      const { droneId, participantId, annotationId } = alert.subject;
      const position = participantId ? state.participants[participantId]?.position : undefined;
      return item(state, event, {
        id: `alert:${alert.id}`,
        kind: 'alert',
        categories: [droneId ? 'drone' : annotationId ? 'hazards' : 'people'],
        important: alert.severity === 'critical',
        title: clip(alert.message),
        ...(position ? { lat: position.lat, lng: position.lng } : {}),
        ...(droneId ? { droneId } : {}),
        ...(annotationId ? { annotationId } : {}),
      });
    }
    case 'participant.joined':
      return item(state, event, {
        actorId: event.payload.id,
        kind: 'person',
        categories: ['people'],
        important: false,
        title: `${event.payload.displayName} joined`,
        detail: [event.payload.organization, event.payload.team].filter(Boolean).join(' · '),
      });
    case 'participant.left':
      return item(state, event, {
        actorId: event.payload.participantId,
        kind: 'person',
        categories: ['people'],
        important: false,
        title: `${who(state, event.payload.participantId).name} left`,
      });
    case 'ownership.transferred':
      return item(state, event, {
        kind: 'command',
        categories: ['people', 'orders'],
        important: true,
        title: `Command handed from ${who(state, event.payload.fromParticipantId).name} to ${who(state, event.payload.toParticipantId).name}`,
      });
    case 'drone_request.created':
    case 'drone_request.updated': {
      const request = event.payload;
      const target = request.target;
      const point =
        'lat' in target
          ? target
          : 'annotationId' in target && state.annotations[target.annotationId]
            ? annotationCentre(state.annotations[target.annotationId]!)
            : 'participantId' in target
              ? state.participants[target.participantId]?.position
              : undefined;
      const requester = who(state, request.requestedBy).name;
      return item(state, event, {
        id: `request:${request.id}`,
        actorId:
          event.type === 'drone_request.created'
            ? request.requestedBy
            : (request.handledBy ?? request.requestedBy),
        kind: 'request',
        categories: ['drone'],
        title:
          event.type === 'drone_request.created'
            ? `${requester} asked the drone team: ${humanize(request.kind)} — ${requestTargetLabel(state, request)}${request.note ? ` (${clip(request.note, 80)})` : ''}`
            : `Drone request from ${requester}: ${droneRequestStatusText(state, request)}`,
        important: request.urgency === 'urgent' || request.coverage === 'lost',
        ...(point ? { lat: point.lat, lng: point.lng } : {}),
        ...('annotationId' in target ? { annotationId: target.annotationId } : {}),
        ...(request.assignedDroneId ? { droneId: request.assignedDroneId } : {}),
      });
    }
    case 'incident.created':
      return item(state, event, {
        kind: 'incident',
        categories: [],
        important: true,
        title: 'Incident started',
      });
    case 'incident.ended':
      return item(state, event, {
        kind: 'incident',
        categories: [],
        important: true,
        title: 'Incident ended',
      });
    default:
      return null;
  }
}

/** Items newest first; a later event about the same subject replaces the earlier item. */
export function buildFeed(
  events: readonly IncidentEvent[],
  state: IncidentState,
  viewerId?: string,
): FeedItem[] {
  const byId = new Map<string, FeedItem>();
  for (const event of events) {
    const next = feedItemFor(event, state, viewerId);
    if (!next) continue;
    const previous = byId.get(next.id);
    if (!previous || previous.seq < next.seq)
      byId.set(next.id, previous ? { ...next, at: previous.at } : next);
  }
  return [...byId.values()].sort((left, right) => right.seq - left.seq);
}

export function filterFeed(
  items: readonly FeedItem[],
  options: { filter: FeedFilter; importantOnly: boolean; query: string },
): FeedItem[] {
  const query = options.query.trim().toLowerCase();
  return items.filter(
    (entry) =>
      (options.filter === 'all' || entry.categories.includes(options.filter)) &&
      (!options.importantOnly || entry.important) &&
      (!query || entry.search.includes(query)),
  );
}
