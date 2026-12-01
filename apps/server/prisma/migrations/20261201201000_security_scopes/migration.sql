CREATE TABLE "IncidentDrone" (
    "incidentId" UUID NOT NULL,
    "droneId" UUID NOT NULL,
    "attachedAt" BIGINT NOT NULL,
    "detachedAt" BIGINT,

    CONSTRAINT "IncidentDrone_pkey" PRIMARY KEY ("incidentId", "droneId")
);

INSERT INTO "IncidentDrone" ("incidentId", "droneId", "attachedAt")
SELECT "incidentId", "id", "lastTelemetryAt"
FROM "Drone";

ALTER TABLE "Drone" DROP CONSTRAINT "Drone_incidentId_fkey";
DROP INDEX "Drone_incidentId_idx";
ALTER TABLE "Drone" DROP COLUMN "incidentId";

CREATE INDEX "IncidentDrone_incidentId_detachedAt_idx"
ON "IncidentDrone"("incidentId", "detachedAt");
CREATE INDEX "IncidentDrone_droneId_idx"
ON "IncidentDrone"("droneId");

ALTER TABLE "IncidentDrone"
ADD CONSTRAINT "IncidentDrone_incidentId_fkey"
FOREIGN KEY ("incidentId") REFERENCES "Incident"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "IncidentDrone"
ADD CONSTRAINT "IncidentDrone_droneId_fkey"
FOREIGN KEY ("droneId") REFERENCES "Drone"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "IncidentWriteRateLimit" (
    "sessionId" UUID NOT NULL,
    "windowStartedAt" BIGINT NOT NULL,
    "attempts" INTEGER NOT NULL,

    CONSTRAINT "IncidentWriteRateLimit_pkey" PRIMARY KEY ("sessionId")
);

ALTER TABLE "IncidentWriteRateLimit"
ADD CONSTRAINT "IncidentWriteRateLimit_sessionId_fkey"
FOREIGN KEY ("sessionId") REFERENCES "Session"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
