ALTER TABLE "Participant"
ADD COLUMN "presenceStatus" TEXT NOT NULL DEFAULT 'disconnected',
ADD COLUMN "lastHeartbeatAt" BIGINT,
ADD COLUMN "batteryPercent" INTEGER;

ALTER TABLE "Participant"
ADD CONSTRAINT "Participant_batteryPercent_check"
CHECK ("batteryPercent" IS NULL OR ("batteryPercent" >= 0 AND "batteryPercent" <= 100));

CREATE TABLE "IncidentTeam" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 4,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "IncidentTeam_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IncidentTeam_incidentId_name_key"
ON "IncidentTeam"("incidentId", "name");
CREATE INDEX "IncidentTeam_incidentId_idx"
ON "IncidentTeam"("incidentId");

ALTER TABLE "IncidentTeam"
ADD CONSTRAINT "IncidentTeam_incidentId_fkey"
FOREIGN KEY ("incidentId") REFERENCES "Incident"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
