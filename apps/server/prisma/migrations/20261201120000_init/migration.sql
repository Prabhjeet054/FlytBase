-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Incident" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" BIGINT NOT NULL,
    "endedAt" BIGINT,
    "ownerParticipantId" UUID NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "siteId" TEXT,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Participant" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "displayName" TEXT NOT NULL,
    "organization" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "team" TEXT,
    "joinedAt" BIGINT NOT NULL,
    "leftAt" BIGINT,
    "deviceKind" TEXT NOT NULL,
    "lastSeenAt" BIGINT NOT NULL,

    CONSTRAINT "Participant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invite" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdBy" UUID NOT NULL,
    "createdAt" BIGINT NOT NULL,
    "expiresAt" BIGINT,
    "revokedAt" BIGINT,
    "maxUses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Invite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" BIGINT NOT NULL,
    "revokedAt" BIGINT,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Drone" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "capabilities" TEXT[],
    "status" TEXT NOT NULL,
    "lastTelemetryAt" BIGINT NOT NULL,

    CONSTRAINT "Drone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Annotation" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "geometry" JSONB NOT NULL,
    "style" JSONB,
    "assignedTeam" TEXT,
    "supersedesId" UUID,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "createdBy" UUID NOT NULL,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "Annotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "fromParticipantId" UUID NOT NULL,
    "audience" JSONB NOT NULL,
    "priority" TEXT NOT NULL,
    "requiresAck" BOOLEAN NOT NULL,
    "body" TEXT NOT NULL,
    "attachments" JSONB NOT NULL,
    "context" JSONB,
    "clientId" UUID NOT NULL,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Receipt" (
    "messageId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "deliveredAt" BIGINT,
    "readAt" BIGINT,
    "ackedAt" BIGINT,

    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("messageId","participantId")
);

-- CreateTable
CREATE TABLE "Media" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "durationMs" INTEGER,
    "thumbUrl" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "headingDeg" DOUBLE PRECISION,
    "capturedAt" BIGINT NOT NULL,

    CONSTRAINT "Media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DroneRequest" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "target" JSONB NOT NULL,
    "note" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "assignedDroneId" UUID,
    "requestedBy" UUID NOT NULL,
    "handledBy" UUID,
    "createdAt" BIGINT NOT NULL,
    "updatedAt" BIGINT,
    "acceptedAt" BIGINT,
    "startedAt" BIGINT,
    "completedAt" BIGINT,
    "declinedAt" BIGINT,

    CONSTRAINT "DroneRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "subject" JSONB NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" BIGINT NOT NULL,
    "resolvedAt" BIGINT,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Bookmark" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "timelineAt" BIGINT NOT NULL,
    "note" TEXT,
    "createdBy" UUID NOT NULL,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "Bookmark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "incidentId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "actorKind" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "occurredAt" BIGINT NOT NULL,
    "recordedAt" BIGINT NOT NULL,
    "payload" JSONB NOT NULL,
    "prevHash" TEXT NOT NULL,
    "hash" TEXT NOT NULL,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("incidentId","seq")
);

-- CreateTable
CREATE TABLE "PositionSample" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION,
    "heading" DOUBLE PRECISION,
    "capturedAt" BIGINT NOT NULL,
    "receivedAt" BIGINT NOT NULL,

    CONSTRAINT "PositionSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Participant_incidentId_idx" ON "Participant"("incidentId");

-- CreateIndex
CREATE INDEX "Invite_incidentId_idx" ON "Invite"("incidentId");

-- CreateIndex
CREATE INDEX "Session_incidentId_idx" ON "Session"("incidentId");

-- CreateIndex
CREATE INDEX "Session_participantId_idx" ON "Session"("participantId");

-- CreateIndex
CREATE INDEX "Drone_incidentId_idx" ON "Drone"("incidentId");

-- CreateIndex
CREATE INDEX "Annotation_incidentId_idx" ON "Annotation"("incidentId");

-- CreateIndex
CREATE INDEX "Message_incidentId_idx" ON "Message"("incidentId");

-- CreateIndex
CREATE INDEX "Receipt_incidentId_idx" ON "Receipt"("incidentId");

-- CreateIndex
CREATE INDEX "Media_incidentId_idx" ON "Media"("incidentId");

-- CreateIndex
CREATE INDEX "DroneRequest_incidentId_idx" ON "DroneRequest"("incidentId");

-- CreateIndex
CREATE INDEX "Alert_incidentId_idx" ON "Alert"("incidentId");

-- CreateIndex
CREATE INDEX "Bookmark_incidentId_idx" ON "Bookmark"("incidentId");

-- CreateIndex
CREATE INDEX "Event_incidentId_recordedAt_idx" ON "Event"("incidentId", "recordedAt");

-- CreateIndex
CREATE INDEX "PositionSample_incidentId_subjectKind_subjectId_receivedAt_idx" ON "PositionSample"("incidentId", "subjectKind", "subjectId", "receivedAt");

-- AddForeignKey
ALTER TABLE "Participant" ADD CONSTRAINT "Participant_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invite" ADD CONSTRAINT "Invite_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "Participant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Drone" ADD CONSTRAINT "Drone_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Annotation" ADD CONSTRAINT "Annotation_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DroneRequest" ADD CONSTRAINT "DroneRequest_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionSample" ADD CONSTRAINT "PositionSample_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The event log is append-only. UPDATE, DELETE, and TRUNCATE raise.
CREATE FUNCTION "reject_event_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Event log is append-only';
END;
$$;

CREATE TRIGGER "event_append_only"
BEFORE UPDATE OR DELETE ON "Event"
FOR EACH ROW
EXECUTE FUNCTION "reject_event_mutation"();

CREATE TRIGGER "event_no_truncate"
BEFORE TRUNCATE ON "Event"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_event_mutation"();


