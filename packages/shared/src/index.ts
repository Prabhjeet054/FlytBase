/** Public name of the shared library. Schemas and the freshness engine will live here. */
export const sharedPackageName = '@lir/shared' as const;

export const SHARED_OK = true;

export type SharedPackageName = typeof sharedPackageName;

export { formatAge, formatAgeWords } from './format-age.js';
export {
  CSI_DETECTION_LABELS,
  CSI_DRONE_EVENT_KINDS,
  CSI_VERSION,
  CSI_VIDEO_HEADER_BYTES,
  CSI_VIDEO_MAGIC,
  csiDetectionBboxSchema,
  csiDroneCameraSchema,
  csiDroneDetectionSchema,
  csiDroneEventKindSchema,
  csiDroneEventSchema,
  csiDroneEventSeveritySchema,
  csiDronePositionSchema,
  csiDroneRegisterSchema,
  csiDroneStreamDescriptorSchema,
  csiDroneTelemetrySchema,
  csiDroneUnregisterSchema,
  csiServerAckSchema,
  csiServerRequestNotifySchema,
  csiServerToSimMessageSchema,
  csiSimHelloSchema,
  csiSimToServerMessageSchema,
  csiStreamIdSchema,
  csiStreamKindSchema,
  csiVideoFrameHeaderSchema,
  decodeCsiVideoFrame,
  encodeCsiVideoFrame,
} from './csi.js';
export type {
  CsiDroneCamera,
  CsiDroneDetection,
  CsiDroneEvent,
  CsiDronePosition,
  CsiDroneRegister,
  CsiDroneTelemetry,
  CsiDroneUnregister,
  CsiServerAck,
  CsiServerRequestNotify,
  CsiServerToSimMessage,
  CsiSimHello,
  CsiSimToServerMessage,
  CsiStreamDescriptor,
  CsiVideoFrameHeader,
} from './csi.js';
export {
  FRESHNESS_THRESHOLDS,
  computeDroneFreshness,
  computeDroneTelemetryFreshness,
  computeFreshness,
  computeTelemetryFieldFreshness,
} from './freshness/index.js';
export type {
  ComputeFreshnessInput,
  DroneFreshnessSummary,
  FreshnessKind,
  FreshnessReason,
  FreshnessResult,
  FreshnessState,
  FreshnessThresholdConfig,
  TelemetryFreshnessOptions,
} from './freshness/index.js';
export { bearingDeg, haversineMeters, pointInPolygon } from './geo.js';
export {
  METERS_PER_DEG_LAT,
  cameraBasis,
  cameraFootprint,
  cameraGroundFootprint,
  fromEnu,
  groundHit,
  imagePointToGround,
  metersPerDegLng,
  projectEnu,
  toEnu,
} from './geo/footprint.js';
export type { CameraBasis, CameraPose, ImagePoint, Vec3 } from './geo/footprint.js';
export {
  POSITION_SHARING,
  decidePositionSend,
  headingFromOrientation,
  normalizeDeg,
  thinQueuedTrack,
} from './position/sharing.js';
export type {
  PositionSendDecision,
  PositionSendInput,
  PositionSendReason,
  SentFix,
  TimedPoint,
} from './position/sharing.js';
export { Priority, priorityByEventType, priorityOf } from './priority.js';
export {
  alertKindSchema,
  alertSchema,
  alertSeveritySchema,
  alertSubjectSchema,
} from './schemas/alert.js';
export type { Alert, AlertKind, AlertSeverity, AlertSubject } from './schemas/alert.js';
export {
  annotationCallsignSchema,
  annotationCategorySchema,
  annotationKindSchema,
  annotationSchema,
  annotationSeveritySchema,
  annotationStatusSchema,
  annotationStyleSchema,
} from './schemas/annotation.js';
export type {
  Annotation,
  AnnotationCategory,
  AnnotationKind,
  AnnotationSeverity,
  AnnotationStatus,
  AnnotationStyle,
} from './schemas/annotation.js';
export {
  CATEGORY_CALLSIGN_PREFIX,
  CATEGORY_EDITORS,
  CATEGORY_KINDS,
  COMMAND_ROLES,
  callsignReferences,
  canCreateCategory,
  canEditAnnotation,
  nextCallsign,
} from './annotations/policy.js';
export {
  NO_GO_LINE_REACH_M,
  VERSIONED_CATEGORIES,
  isVersionedCategory,
  lineSide,
  noGoStatusText,
  noGoZonesAt,
  replacedAt,
  ringAreaM2,
  zoneChangeVerb,
  zoneContainsPoint,
  zoneVersions,
} from './annotations/geofence.js';
export type { LineSideResult, NoGoHit } from './annotations/geofence.js';
export {
  PLUME,
  angleBetween,
  areaGrowth,
  areaIncluding,
  assessStaging,
  currentWind,
  destination,
  distanceToAreaEdge,
  downwindDeg,
  droneWind,
  hotspotsOutsideArea,
  insidePlume,
  nearestRoad,
  normalizeBearing,
  plumeCone,
  ringCentre,
  upwindCheck,
} from './annotations/staging.js';
export type { RoadLike, StagingAssessment, WindReading } from './annotations/staging.js';
export {
  DRONE_REQUEST_KIND_LABELS,
  DRONE_TEAM_ROLES,
  FOLLOW_LOST_AFTER_MS,
  MIN_SUGGEST_BATTERY_PCT,
  droneBatteryPct,
  droneCoversTarget,
  droneIsLive,
  dronesViewingPoint,
  REQUEST_TELEMETRY_MAX_AGE_MS,
  droneRequestInvolves,
  droneRequestQueue,
  droneRequestStatusText,
  isDroneTeamRole,
  requestIsActive,
  requestTargetLabel,
  requestTargetPoints,
  suggestDrone,
} from './droneRequests/requests.js';
export {
  FEED_EVENT_TYPES,
  FEED_FILTERS,
  FEED_FILTER_LABELS,
  annotationCentre,
  buildFeed,
  feedItemFor,
  filterFeed,
} from './feed/feedItems.js';
export type { FeedFilter, FeedItem, FeedKind } from './feed/feedItems.js';
export {
  NO_SIGNAL_AFTER_MS,
  URGENT_ESCALATE_AFTER_MS,
  URGENT_MAX_CHARS,
  URGENT_TEMPLATES,
  isUrgentOrder,
  pendingUrgentFor,
  unacknowledged,
  urgentDelivery,
  urgentRecipients,
} from './messaging/urgent.js';
export type { DeliveryState, RecipientDelivery } from './messaging/urgent.js';
export {
  audienceLabel,
  callsignRefs,
  eventVisibleTo,
  groupId,
  inAudience,
  messageIsFor,
  parseGroupId,
  parseMentions,
  redactStateFor,
  resolveRecipients,
} from './messaging/audience.js';
export type { GroupKind } from './messaging/audience.js';
export {
  KNOWLEDGE_LABELS,
  KNOWLEDGE_TYPES,
  KNOWLEDGE_WARN_RADIUS_M,
  SITE_HAZARD_CATEGORIES,
  distanceToAnnotationM,
  isCriticalKnowledge,
  itemInSector,
  knowledgeWarnings,
} from './annotations/knowledge.js';
export type { KnowledgeType, KnowledgeWarning } from './annotations/knowledge.js';
export {
  PHOTO_LIMITS,
  PHOTO_TAGS,
  chunkCount,
  describePhotoPlace,
  nearestSiteFeature,
  sniffImageType,
} from './media/photoContext.js';
export type { PhotoTag, SiteFeatureLike } from './media/photoContext.js';
export {
  COVERAGE_BUFFER_M,
  OVERLAP_TOLERANCE_M2,
  SECTOR_STATUSES,
  SECTOR_STATUS_LABELS,
  findSectorOverlap,
  multiPolygonAreaM2,
  sectorAt,
  sectorCoverage,
  sectorStatus,
  sortSectorBoard,
  splitSearchArea,
  trackSegments,
} from './annotations/sectors.js';
export type {
  SectorBoardRow,
  SectorCoverage,
  SectorOverlap,
  SectorStatus,
  TrackPoint,
} from './annotations/sectors.js';
export {
  ringSelfIntersects,
  segmentsIntersect,
  validateAnnotationGeometry,
} from './annotations/validate.js';
export type { GeometryCheck } from './annotations/validate.js';
export { droneSchema } from './schemas/drone.js';
export type { Drone } from './schemas/drone.js';
export {
  droneRequestKindSchema,
  droneRequestSchema,
  droneRequestUrgencySchema,
  droneSuggestionReasonSchema,
  droneRequestCoverageSchema,
  droneRequestStatusSchema,
  droneRequestTargetSchema,
  droneRequestTimestampsSchema,
} from './schemas/drone-request.js';
export type {
  DroneRequest,
  DroneRequestUrgency,
  DroneSuggestionReason,
  DroneRequestKind,
  DroneRequestStatus,
  DroneRequestTarget,
  DroneRequestTimestamps,
} from './schemas/drone-request.js';
export {
  alertRaisedPayloadSchema,
  alertResolvedPayloadSchema,
  annotationCreatedPayloadSchema,
  annotationRemovedPayloadSchema,
  annotationUpdatedPayloadSchema,
  bookmarkAddedPayloadSchema,
  droneDetectionPayloadSchema,
  droneEventPayloadSchema,
  droneRegisteredPayloadSchema,
  droneRemovedPayloadSchema,
  droneRequestCreatedPayloadSchema,
  droneRequestUpdatedPayloadSchema,
  droneStreamStatePayloadSchema,
  droneStreamStateSchema,
  droneTelemetrySampledPayloadSchema,
  handoverNotePayloadSchema,
  incidentCreatedPayloadSchema,
  incidentEndedPayloadSchema,
  incidentUpdatedPayloadSchema,
  inviteCreatedPayloadSchema,
  inviteRevokedPayloadSchema,
  liveShareStartedPayloadSchema,
  liveShareStoppedPayloadSchema,
  liveShareRequestedPayloadSchema,
  groupCreatedPayloadSchema,
  messageEscalatedPayloadSchema,
  liveShareDeclinedPayloadSchema,
  liveShareStopReasonSchema,
  mediaSharedPayloadSchema,
  messageSentPayloadSchema,
  ownershipTransferredPayloadSchema,
  participantJoinedPayloadSchema,
  participantLeftPayloadSchema,
  participantPresencePayloadSchema,
  participantUpdatedPayloadSchema,
  positionSampledPayloadSchema,
  receiptUpdatedPayloadSchema,
} from './schemas/event-payloads.js';
export {
  actorKindSchema,
  actorSchema,
  alertRaisedEventSchema,
  alertResolvedEventSchema,
  annotationCreatedEventSchema,
  annotationRemovedEventSchema,
  annotationUpdatedEventSchema,
  bookmarkAddedEventSchema,
  droneEventEventSchema,
  droneRegisteredEventSchema,
  droneRemovedEventSchema,
  droneRequestCreatedEventSchema,
  droneRequestUpdatedEventSchema,
  droneStreamStateEventSchema,
  droneTelemetrySampledEventSchema,
  eventEnvelopeSchema,
  handoverNoteEventSchema,
  incidentCreatedEventSchema,
  incidentEndedEventSchema,
  incidentEventSchema,
  incidentUpdatedEventSchema,
  inviteCreatedEventSchema,
  inviteRevokedEventSchema,
  liveShareStartedEventSchema,
  liveShareStoppedEventSchema,
  mediaSharedEventSchema,
  messageSentEventSchema,
  ownershipTransferredEventSchema,
  participantConnectedEventSchema,
  participantDisconnectedEventSchema,
  participantJoinedEventSchema,
  participantLeftEventSchema,
  participantUpdatedEventSchema,
  positionSampledEventSchema,
  receiptUpdatedEventSchema,
} from './schemas/incident-event.js';
export type {
  Actor,
  ActorKind,
  IncidentEvent,
  IncidentEventOf,
  IncidentEventType,
} from './schemas/incident-event.js';
export {
  geometrySchema,
  lineStringGeometrySchema,
  pointGeometrySchema,
  polygonGeometrySchema,
} from './schemas/geometry.js';
export type {
  Geometry,
  LineStringGeometry,
  PointGeometry,
  PolygonGeometry,
} from './schemas/geometry.js';
export {
  incidentSchema,
  incidentStatusSchema,
  incidentTypeSchema,
  manualWindSchema,
} from './schemas/incident.js';
export type { Incident, IncidentStatus, IncidentType, ManualWind } from './schemas/incident.js';
export { mediaKindSchema, mediaRefSchema } from './schemas/media.js';
export type { MediaKind, MediaRef } from './schemas/media.js';
export {
  audienceSchema,
  messageContextSchema,
  messagePrioritySchema,
  messageSchema,
  FIELD_STATUSES,
  MAYDAY_RADIUS_M,
  QUICK_REPLIES,
  messageTagSchema,
} from './schemas/message.js';
export type {
  Audience,
  Message,
  MessageContext,
  MessagePriority,
  MessageTag,
} from './schemas/message.js';
export {
  participantRoleSchema,
  participantSchema,
  phoneNumberSchema,
} from './schemas/participant.js';
export type { Participant, ParticipantRole } from './schemas/participant.js';
export { positionSchema } from './schemas/position.js';
export type { Position } from './schemas/position.js';
export {
  deviceKindSchema,
  latLngSchema,
  latitudeSchema,
  longitudeSchema,
  timestampMsSchema,
  uuidSchema,
} from './schemas/primitives.js';
export type { DeviceKind, LatLng, TimestampMs, Uuid } from './schemas/primitives.js';
export { receiptSchema } from './schemas/receipt.js';
export type { Receipt } from './schemas/receipt.js';
export {
  annotationRemoveCommandPayloadSchema,
  annotationSubmitCommandPayloadSchema,
  annotationSubmitPayloadSchema,
  bookmarkAddCommandPayloadSchema,
  bookmarkAddPayloadSchema,
  clientSocketEvents,
  commandAckPayloadSchema,
  commandErrorPayloadSchema,
  droneRequestCommandPayloadSchema,
  droneRequestUpdateCommandPayloadSchema,
  droneRequestSubmitPayloadSchema,
  eventsBatchPayloadSchema,
  eventsFetchPayloadSchema,
  handoverSubmitPayloadSchema,
  helloPayloadSchema,
  liveShareStartCommandPayloadSchema,
  liveShareStartPayloadSchema,
  liveShareStopCommandPayloadSchema,
  liveShareStopPayloadSchema,
  liveShareRequestCommandPayloadSchema,
  groupCreateCommandPayloadSchema,
  liveShareDeclineCommandPayloadSchema,
  messageSendCommandPayloadSchema,
  messageResendCommandPayloadSchema,
  messageSendPayloadSchema,
  positionSampleCommandPayloadSchema,
  positionSamplePayloadSchema,
  receiptUpdatePayloadSchema,
  serverSocketEvents,
  sessionErrorPayloadSchema,
  sessionJoinPayloadSchema,
  sessionLeavePayloadSchema,
  sessionReadyPayloadSchema,
  socketCommandSchema,
} from './schemas/socket.js';
export type {
  ClientToServer,
  CommandAckPayload,
  CommandErrorPayload,
  EventsBatchPayload,
  EventsFetchPayload,
  HelloPayload,
  ServerToClient,
  SnapshotPayload,
  SocketCommand,
  SocketCommandOf,
  SocketCommandReply,
  SocketCommandType,
} from './schemas/socket.js';
export {
  droneCameraViewSchema,
  telemetrySchema,
  telemetrySeveritySchema,
  telemetryValueSchema,
} from './schemas/telemetry.js';
export type {
  DroneCameraView,
  Telemetry,
  TelemetrySeverity,
  TelemetryValue,
} from './schemas/telemetry.js';
export {
  GapError,
  activeZones,
  buildState,
  createInitialState,
  dronesSeeingPoint,
  footprintForDrone,
  participantsByTeam,
  pendingAcks,
  reduce,
  unreadFor,
  zonesContaining,
} from './state/index.js';
export type {
  AlertsState,
  AnnotationState,
  BookmarkState,
  DroneCameraState,
  DroneDetectionState,
  DroneState,
  DroneStreamStateValue,
  DroneTelemetryField,
  DroneWarning,
  EntityPosition,
  HandoverNoteState,
  IncidentState,
  IncidentSummaryState,
  InviteState,
  LiveShareState,
  MediaState,
  ParticipantPresence,
  ParticipantState,
  TeamState,
} from './state/index.js';
