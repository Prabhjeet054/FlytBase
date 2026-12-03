import { produce, type Draft } from 'immer';
import type { Annotation } from '../schemas/annotation.js';
import type { DroneRequest } from '../schemas/drone-request.js';
import type { Geometry } from '../schemas/geometry.js';
import type { IncidentEvent } from '../schemas/incident-event.js';
import type { Audience, Message } from '../schemas/message.js';
import type { Position } from '../schemas/position.js';
import type { AnnotationState, EntityPosition, IncidentState } from './types.js';

export class GapError extends Error {
  readonly expectedSeq: number;
  readonly actualSeq: number;

  constructor(lastSeq: number, actualSeq: number) {
    const expectedSeq = lastSeq + 1;
    super(`Event sequence gap: expected seq ${expectedSeq}, received ${actualSeq}`);
    this.name = 'GapError';
    this.expectedSeq = expectedSeq;
    this.actualSeq = actualSeq;
  }
}

export function createInitialState(): IncidentState {
  return {
    incident: null,
    participants: {},
    teams: {},
    drones: {},
    annotations: {},
    messages: {},
    receipts: {},
    media: {},
    droneRequests: {},
    alerts: {
      active: {},
      resolved: {},
    },
    liveShares: {},
    liveShareRequests: {},
    groups: {},
    escalations: {},
    bookmarks: {},
    invites: {},
    handovers: [],
    lastSeq: 0,
  };
}

function toEntityPosition(position: Position): EntityPosition {
  return {
    lat: position.lat,
    lng: position.lng,
    ...(position.accuracyM !== undefined ? { accuracyM: position.accuracyM } : {}),
    ...(position.headingDeg !== undefined ? { headingDeg: position.headingDeg } : {}),
    ...(position.speedMps !== undefined ? { speedMps: position.speedMps } : {}),
    ...(position.source !== undefined ? { source: position.source } : {}),
    capturedAt: position.capturedAt,
    receivedAt: position.receivedAt,
  };
}

function cloneGeometry(geometry: Geometry): Geometry {
  switch (geometry.type) {
    case 'Point':
      return { type: 'Point', coordinates: [...geometry.coordinates] };
    case 'LineString':
      return {
        type: 'LineString',
        coordinates: geometry.coordinates.map((point) => [...point]),
      };
    case 'Polygon':
      return {
        type: 'Polygon',
        coordinates: geometry.coordinates.map((ring) => ring.map((point) => [...point])),
      };
  }
}

function cloneAnnotation(annotation: Annotation): AnnotationState {
  return {
    ...annotation,
    geometry: cloneGeometry(annotation.geometry),
    ...(annotation.style !== undefined ? { style: { ...annotation.style } } : {}),
  };
}

function cloneAudience(audience: Audience): Audience {
  if (audience.type === 'direct') {
    return { type: 'direct', participantIds: [...audience.participantIds] };
  }
  return { ...audience };
}

function cloneMessage(message: Message): Message {
  return {
    ...message,
    audience: cloneAudience(message.audience),
    attachments: message.attachments.map((attachment) => ({ ...attachment })),
    ...(message.context !== undefined ? { context: { ...message.context } } : {}),
  };
}

function cloneDroneRequest(request: DroneRequest): DroneRequest {
  return {
    ...request,
    target: { ...request.target },
    timestamps: { ...request.timestamps },
  };
}

function ensureTeamMember(
  draft: Draft<IncidentState>,
  teamName: string,
  participantId: string,
): void {
  const team = (draft.teams[teamName] ??= { name: teamName, memberIds: [] });
  if (!team.memberIds.includes(participantId)) {
    team.memberIds.push(participantId);
  }
}

function removeTeamMember(
  draft: Draft<IncidentState>,
  teamName: string,
  participantId: string,
): void {
  const team = draft.teams[teamName];
  if (!team) return;
  const idx = team.memberIds.indexOf(participantId);
  if (idx !== -1) {
    team.memberIds.splice(idx, 1);
  }
}

function applyEvent(draft: Draft<IncidentState>, event: IncidentEvent): void {
  switch (event.type) {
    case 'incident.created': {
      const payload = event.payload;
      draft.incident = {
        ...payload,
        location: { ...payload.location },
      };
      break;
    }

    case 'incident.updated': {
      if (!draft.incident) break;
      const payload = event.payload;
      if (payload.title !== undefined) draft.incident.title = payload.title;
      if (payload.type !== undefined) draft.incident.type = payload.type;
      if (payload.location !== undefined) draft.incident.location = { ...payload.location };
      if (payload.wind !== undefined) draft.incident.wind = { ...payload.wind };
      if (payload.siteId !== undefined) {
        if (payload.siteId === null) {
          delete draft.incident.siteId;
        } else {
          draft.incident.siteId = payload.siteId;
        }
      }
      break;
    }

    case 'incident.ended': {
      if (!draft.incident) break;
      draft.incident.status = 'ended';
      draft.incident.endedAt = event.payload.endedAt;
      draft.incident.closedBy = event.payload.closedBy;
      break;
    }

    case 'ownership.transferred': {
      const { fromParticipantId, toParticipantId } = event.payload;
      if (draft.incident) {
        draft.incident.ownerParticipantId = toParticipantId;
      }
      const fromParticipant = draft.participants[fromParticipantId];
      if (fromParticipant && fromParticipant.role === 'owner') {
        fromParticipant.role = 'commander';
      }
      const toParticipant = draft.participants[toParticipantId];
      if (toParticipant) {
        toParticipant.role = 'owner';
      }
      break;
    }

    case 'invite.created': {
      const { inviteId, role, createdBy } = event.payload;
      draft.invites[inviteId] = {
        inviteId,
        role,
        createdBy,
        createdAt: event.recordedAt,
        revoked: false,
      };
      break;
    }

    case 'invite.revoked': {
      const invite = draft.invites[event.payload.inviteId];
      if (invite) {
        invite.revoked = true;
        invite.revokedAt = event.recordedAt;
      }
      break;
    }

    case 'participant.joined': {
      const p = event.payload;
      draft.participants[p.id] = {
        id: p.id,
        incidentId: p.incidentId,
        displayName: p.displayName,
        organization: p.organization,
        role: p.role,
        ...(p.team !== undefined ? { team: p.team } : {}),
        deviceKind: p.deviceKind,
        joinedAt: p.joinedAt,
        ...(p.leftAt !== undefined ? { leftAt: p.leftAt } : {}),
        lastSeenAt: p.lastSeenAt,
        presence: p.leftAt !== undefined ? 'disconnected' : 'connected',
        ...(p.phone !== undefined ? { phone: p.phone } : {}),
      };
      if (p.team !== undefined && p.leftAt === undefined) {
        ensureTeamMember(draft, p.team, p.id);
      }
      break;
    }

    case 'participant.left': {
      const { participantId, leftAt } = event.payload;
      const participant = draft.participants[participantId];
      if (participant) {
        participant.leftAt = leftAt;
        participant.presence = 'disconnected';
        participant.lastSeenAt = Math.max(participant.lastSeenAt, leftAt);
        if (participant.team !== undefined) {
          removeTeamMember(draft, participant.team, participant.id);
        }
      }
      break;
    }

    case 'participant.connected': {
      const { participantId, at } = event.payload;
      const participant = draft.participants[participantId];
      if (participant) {
        participant.presence = 'connected';
        participant.lastConnectedAt = at;
        participant.lastSeenAt = Math.max(participant.lastSeenAt, at);
      }
      break;
    }

    case 'participant.disconnected': {
      const { participantId, at } = event.payload;
      const participant = draft.participants[participantId];
      if (participant) {
        participant.presence = 'disconnected';
        participant.lastDisconnectedAt = at;
        participant.lastSeenAt = Math.max(participant.lastSeenAt, at);
      }
      break;
    }

    case 'participant.updated': {
      const payload = event.payload;
      const participant = draft.participants[payload.participantId];
      if (!participant) break;
      if (payload.displayName !== undefined) participant.displayName = payload.displayName;
      if (payload.organization !== undefined) participant.organization = payload.organization;
      if (payload.role !== undefined) participant.role = payload.role;
      if (payload.deviceKind !== undefined) participant.deviceKind = payload.deviceKind;
      if (payload.joinMs !== undefined) participant.joinMs = payload.joinMs;
      if (payload.team !== undefined) {
        const previousTeam = participant.team;
        if (previousTeam !== undefined && previousTeam !== payload.team) {
          removeTeamMember(draft, previousTeam, participant.id);
        }
        if (payload.team === null) {
          delete participant.team;
        } else {
          participant.team = payload.team;
          if (participant.leftAt === undefined) {
            ensureTeamMember(draft, payload.team, participant.id);
          }
        }
      }
      break;
    }

    case 'position.sampled': {
      const payload = event.payload;
      const nextPos = toEntityPosition(payload);
      if ('participantId' in payload) {
        const participant = draft.participants[payload.participantId];
        if (participant) {
          if (!participant.position || payload.capturedAt >= participant.position.capturedAt) {
            participant.position = nextPos;
          }
          participant.lastSeenAt = Math.max(participant.lastSeenAt, payload.receivedAt);
        }
      } else {
        const drone = draft.drones[payload.droneId];
        if (drone) {
          if (!drone.position || payload.capturedAt >= drone.position.capturedAt) {
            drone.position = nextPos;
          }
        }
      }
      break;
    }

    case 'drone.registered': {
      const d = event.payload;
      const existing = draft.drones[d.id];
      if (existing) {
        existing.name = d.name;
        existing.model = d.model;
        existing.source = d.source;
        existing.capabilities = [...d.capabilities];
        existing.status = d.status;
        existing.lastTelemetryAt = Math.max(existing.lastTelemetryAt, d.lastTelemetryAt);
        existing.attached = true;
      } else {
        draft.drones[d.id] = {
          id: d.id,
          name: d.name,
          model: d.model,
          source: d.source,
          capabilities: [...d.capabilities],
          status: d.status,
          lastTelemetryAt: d.lastTelemetryAt,
          attached: true,
          telemetry: {},
          streamState: 'unavailable',
          warnings: [],
        };
      }
      break;
    }

    case 'drone.removed': {
      const drone = draft.drones[event.payload.droneId];
      if (drone) {
        drone.attached = false;
      }
      break;
    }

    case 'drone.telemetry.sampled': {
      const payload = event.payload;
      const drone = draft.drones[payload.droneId];
      if (!drone) break;
      for (const [fieldKey, fieldValue] of Object.entries(payload.fields)) {
        const previousField = drone.telemetry[fieldKey];
        if (!previousField || payload.capturedAt >= previousField.capturedAt) {
          drone.telemetry[fieldKey] = {
            ...fieldValue,
            capturedAt: payload.capturedAt,
            receivedAt: payload.receivedAt,
          };
        }
      }
      drone.lastTelemetryAt = Math.max(drone.lastTelemetryAt, payload.capturedAt);
      if (payload.camera && payload.capturedAt >= (drone.camera?.capturedAt ?? 0)) {
        drone.camera = {
          ...payload.camera,
          capturedAt: payload.capturedAt,
          receivedAt: payload.receivedAt,
        };
      }
      break;
    }

    case 'drone.event': {
      const { droneId, name, detail } = event.payload;
      const drone = draft.drones[droneId];
      if (drone) {
        if (name === 'link_lost') {
          drone.status = 'disconnected';
        } else if (name === 'link_restored') {
          drone.status = 'connected';
        }
        drone.warnings.push({
          name,
          ...(detail !== undefined ? { detail } : {}),
          ...(event.payload.detection ? { detection: event.payload.detection } : {}),
          occurredAt: event.occurredAt,
          recordedAt: event.recordedAt,
          seq: event.seq,
        });
      }
      break;
    }

    case 'drone.stream.state': {
      const { droneId, streamId, state } = event.payload;
      const drone = draft.drones[droneId];
      if (drone) {
        if (streamId !== undefined) {
          drone.streamById = { ...drone.streamById, [streamId]: state };
          const states = Object.values(drone.streamById);
          drone.streamState = states.includes('live')
            ? 'live'
            : states.includes('delayed')
              ? 'delayed'
              : states.includes('frozen')
                ? 'frozen'
                : states.includes('stopped')
                  ? 'stopped'
                  : state;
        } else {
          drone.streamState = state;
        }
        drone.streamStateUpdatedAt = event.recordedAt;
      }
      break;
    }

    case 'annotation.created':
    case 'annotation.updated': {
      const annotation = event.payload;
      draft.annotations[annotation.id] = cloneAnnotation(annotation);
      if (annotation.supersedesId !== undefined) {
        const previous = draft.annotations[annotation.supersedesId];
        if (previous) {
          previous.status = 'superseded';
        }
      }
      break;
    }

    case 'annotation.removed': {
      const { annotationId, removedAt } = event.payload;
      const annotation = draft.annotations[annotationId];
      if (annotation) {
        annotation.status = 'removed';
        annotation.removedAt = removedAt;
      }
      break;
    }

    case 'message.sent': {
      const message = event.payload;
      draft.messages[message.id] = cloneMessage(message);
      break;
    }

    case 'receipt.updated': {
      const receipt = event.payload;
      const byParticipant = (draft.receipts[receipt.messageId] ??= {});
      const existing = byParticipant[receipt.participantId];
      byParticipant[receipt.participantId] = {
        messageId: receipt.messageId,
        participantId: receipt.participantId,
        ...((existing?.subject ?? receipt.subject) !== undefined
          ? { subject: existing?.subject ?? receipt.subject }
          : {}),
        ...(existing?.deliveredAt !== undefined || receipt.deliveredAt !== undefined
          ? { deliveredAt: existing?.deliveredAt ?? receipt.deliveredAt }
          : {}),
        ...(existing?.readAt !== undefined || receipt.readAt !== undefined
          ? { readAt: existing?.readAt ?? receipt.readAt }
          : {}),
        ...(existing?.ackedAt !== undefined || receipt.ackedAt !== undefined
          ? { ackedAt: existing?.ackedAt ?? receipt.ackedAt }
          : {}),
      };
      break;
    }

    case 'media.shared': {
      const { incidentId, sharedBy, media } = event.payload;
      draft.media[media.id] = {
        ...media,
        incidentId,
        sharedBy,
        sharedAt: event.recordedAt,
      };
      break;
    }

    case 'live_share.started': {
      const { shareId, participantId, url, source, requestId } = event.payload;
      draft.liveShares[shareId] = {
        shareId,
        participantId,
        ...(url !== undefined ? { url } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        startedAt: event.occurredAt,
        recordedAt: event.recordedAt,
        status: 'active',
      };
      const request = requestId ? draft.liveShareRequests[requestId] : undefined;
      if (request) {
        request.status = 'accepted';
        request.shareId = shareId;
      }
      break;
    }

    case 'live_share.requested': {
      const { requestId, participantId, requestedBy, requestedAt } = event.payload;
      draft.liveShareRequests[requestId] = {
        requestId,
        participantId,
        requestedBy,
        requestedAt,
        status: 'pending',
      };
      break;
    }

    case 'message.escalated': {
      const { messageId, participantIds, escalatedAt, by } = event.payload;
      (draft.escalations[messageId] ??= []).push({ participantIds: [...participantIds], at: escalatedAt, by });
      break;
    }

    case 'group.created': {
      const group = event.payload;
      draft.groups[group.groupId] = { ...group, memberIds: [...group.memberIds] };
      break;
    }

    case 'live_share.declined': {
      const request = draft.liveShareRequests[event.payload.requestId];
      if (request) request.status = 'declined';
      break;
    }

    case 'live_share.stopped': {
      const { shareId, stoppedAt, reason } = event.payload;
      const share = draft.liveShares[shareId];
      if (share) {
        share.stoppedAt = stoppedAt;
        share.status = 'stopped';
        if (reason) share.stopReason = reason;
      }
      break;
    }

    case 'drone_request.created':
    case 'drone_request.updated': {
      const request = event.payload;
      draft.droneRequests[request.id] = cloneDroneRequest(request);
      break;
    }

    case 'alert.raised': {
      const alert = event.payload;
      const copy = { ...alert, subject: { ...alert.subject } };
      if (copy.resolvedAt !== undefined) {
        draft.alerts.resolved[copy.id] = copy;
        delete draft.alerts.active[copy.id];
      } else {
        draft.alerts.active[copy.id] = copy;
      }
      break;
    }

    case 'alert.resolved': {
      const { alertId, resolvedAt } = event.payload;
      const activeAlert = draft.alerts.active[alertId];
      if (activeAlert) {
        activeAlert.resolvedAt = resolvedAt;
        draft.alerts.resolved[alertId] = activeAlert;
        delete draft.alerts.active[alertId];
      } else if (draft.alerts.resolved[alertId]) {
        draft.alerts.resolved[alertId].resolvedAt = resolvedAt;
      }
      break;
    }

    case 'bookmark.added': {
      const { bookmarkId, timelineAt, note, createdBy } = event.payload;
      draft.bookmarks[bookmarkId] = {
        bookmarkId,
        timelineAt,
        ...(note !== undefined ? { note } : {}),
        createdBy,
        createdAt: event.recordedAt,
      };
      break;
    }

    case 'handover.note': {
      draft.handovers.push({
        ...event.payload,
        recordedAt: event.recordedAt,
        seq: event.seq,
      });
      break;
    }

    default: {
      const unknownType = (event as { type?: unknown }).type;
      const logger = (globalThis as { console?: { warn?: (message: string) => void } }).console;
      logger?.warn?.(`Ignoring unknown incident event type: ${String(unknownType)}`);
      break;
    }
  }

  draft.lastSeq = event.seq;
}

export function reduce(state: IncidentState, event: IncidentEvent): IncidentState {
  if (event.seq <= state.lastSeq) {
    return state;
  }
  if (event.seq > state.lastSeq + 1) {
    throw new GapError(state.lastSeq, event.seq);
  }
  return produce(state, (draft) => {
    applyEvent(draft, event);
  });
}

export function buildState(
  events: readonly IncidentEvent[],
  upToRecordedAt?: number,
): IncidentState {
  return produce(createInitialState(), (draft) => {
    for (const event of events) {
      if (upToRecordedAt !== undefined && event.recordedAt > upToRecordedAt) {
        break;
      }
      if (event.seq <= draft.lastSeq) {
        continue;
      }
      if (event.seq > draft.lastSeq + 1) {
        throw new GapError(draft.lastSeq, event.seq);
      }
      applyEvent(draft, event);
    }
  });
}
