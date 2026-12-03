import type { z } from 'zod';
import type { Alert } from '../schemas/alert.js';
import type { Annotation } from '../schemas/annotation.js';
import type { DroneRequest } from '../schemas/drone-request.js';
import type { droneStreamStateSchema } from '../schemas/event-payloads.js';
import type { Incident } from '../schemas/incident.js';
import type { MediaRef } from '../schemas/media.js';
import type { Message } from '../schemas/message.js';
import type { ParticipantRole } from '../schemas/participant.js';
import type { DeviceKind, TimestampMs, Uuid } from '../schemas/primitives.js';
import type { Receipt } from '../schemas/receipt.js';
import type { DroneCameraView, TelemetryValue } from '../schemas/telemetry.js';

export type IncidentSummaryState = Incident & {
  closedBy?: string;
};

export type ParticipantPresence = 'connected' | 'disconnected';

export interface EntityPosition {
  lat: number;
  lng: number;
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  source?: 'gps' | 'manual';
  capturedAt: TimestampMs;
  receivedAt: TimestampMs;
}

export interface ParticipantState {
  id: Uuid;
  incidentId: Uuid;
  displayName: string;
  organization: string;
  role: ParticipantRole;
  team?: string;
  deviceKind: DeviceKind;
  joinedAt: TimestampMs;
  leftAt?: TimestampMs;
  lastSeenAt: TimestampMs;
  presence: ParticipantPresence;
  lastConnectedAt?: TimestampMs;
  lastDisconnectedAt?: TimestampMs;
  position?: EntityPosition;
  battery?: number;
  joinMs?: number;
  phone?: string;
}

export interface TeamState {
  name: string;
  memberIds: Uuid[];
}

export type DroneStreamStateValue = z.infer<typeof droneStreamStateSchema>;

export type { DroneCameraView };

export interface DroneCameraState extends DroneCameraView {
  capturedAt: TimestampMs;
  receivedAt: TimestampMs;
}

export interface DroneTelemetryField extends TelemetryValue {
  capturedAt: TimestampMs;
  receivedAt: TimestampMs;
}

export interface DroneDetectionState {
  label: string;
  confidence: number;
  lat: number;
  lng: number;
  streamId: string;
  bbox?: { x: number; y: number; width: number; height: number };
}

export interface DroneWarning {
  name: string;
  detail?: string;
  detection?: DroneDetectionState;
  occurredAt: TimestampMs;
  recordedAt: TimestampMs;
  seq: number;
}

export interface DroneState {
  id: Uuid;
  name: string;
  model: string;
  source: string;
  capabilities: string[];
  status: string;
  lastTelemetryAt: TimestampMs;
  attached: boolean;
  telemetry: Record<string, DroneTelemetryField>;
  position?: EntityPosition;
  /** Latest camera pose. Age this with the telemetry freshness thresholds. */
  camera?: DroneCameraState;
  streamState: DroneStreamStateValue;
  streamStateUpdatedAt?: TimestampMs;
  /** Per-stream health. The drone-level streamState is the best stream still worth showing. */
  streamById?: Record<string, DroneStreamStateValue>;
  warnings: DroneWarning[];
}

export type AnnotationState = Annotation & {
  removedAt?: TimestampMs;
};

export interface MediaState extends MediaRef {
  incidentId: Uuid;
  sharedBy: Uuid;
  sharedAt: TimestampMs;
}

export interface AlertsState {
  active: Record<Uuid, Alert>;
  resolved: Record<Uuid, Alert>;
}

export interface LiveShareState {
  shareId: Uuid;
  participantId: Uuid;
  url?: string;
  startedAt: TimestampMs;
  recordedAt: TimestampMs;
  stoppedAt?: TimestampMs;
  status: 'active' | 'stopped';
  source?: 'phone' | 'link';
  requestId?: Uuid;
  stopReason?: 'stopped' | 'time_limit' | 'left' | 'disconnected' | 'low_battery';
}

export interface EscalationState {
  participantIds: Uuid[];
  at: TimestampMs;
  /** 'auto' after 30 s, or the participant who pressed Resend. */
  by: string;
}

export interface GroupState {
  groupId: Uuid;
  name: string;
  memberIds: Uuid[];
  createdBy: Uuid;
  createdAt: TimestampMs;
}

export interface LiveShareRequestState {
  requestId: Uuid;
  participantId: Uuid;
  requestedBy: Uuid;
  requestedAt: TimestampMs;
  status: 'pending' | 'accepted' | 'declined';
  shareId?: Uuid;
}

export interface BookmarkState {
  bookmarkId: Uuid;
  timelineAt: TimestampMs;
  note?: string;
  createdBy: Uuid;
  createdAt: TimestampMs;
}

export interface InviteState {
  inviteId: Uuid;
  role: ParticipantRole;
  createdBy: Uuid;
  createdAt: TimestampMs;
  revoked: boolean;
  revokedAt?: TimestampMs;
}

export interface HandoverNoteState {
  note: string;
  createdBy: Uuid;
  createdAt: TimestampMs;
  recordedAt: TimestampMs;
  seq: number;
  handoverId?: Uuid;
  targetParticipantId?: Uuid;
  targetInviteId?: Uuid;
}

export interface IncidentState {
  incident: IncidentSummaryState | null;
  participants: Record<Uuid, ParticipantState>;
  teams: Record<string, TeamState>;
  drones: Record<Uuid, DroneState>;
  annotations: Record<Uuid, AnnotationState>;
  messages: Record<Uuid, Message>;
  receipts: Record<Uuid, Record<Uuid, Receipt>>;
  media: Record<Uuid, MediaState>;
  droneRequests: Record<Uuid, DroneRequest>;
  alerts: AlertsState;
  liveShares: Record<Uuid, LiveShareState>;
  liveShareRequests: Record<Uuid, LiveShareRequestState>;
  groups: Record<Uuid, GroupState>;
  /** Escalations of urgent orders, by message id, oldest first. */
  escalations: Record<Uuid, EscalationState[]>;
  bookmarks: Record<Uuid, BookmarkState>;
  invites: Record<Uuid, InviteState>;
  handovers: HandoverNoteState[];
  lastSeq: number;
}
