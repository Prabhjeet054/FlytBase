-- CreateTable
CREATE TABLE "IncidentSnapshot" (
    "incidentId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "state" JSONB NOT NULL,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "IncidentSnapshot_pkey" PRIMARY KEY ("incidentId","seq")
);

-- CreateTable
CREATE TABLE "ClientCommand" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "createdAt" BIGINT NOT NULL,

    CONSTRAINT "ClientCommand_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IncidentSnapshot_incidentId_seq_idx" ON "IncidentSnapshot"("incidentId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "ClientCommand_clientId_key" ON "ClientCommand"("clientId");

-- CreateIndex
CREATE INDEX "ClientCommand_incidentId_idx" ON "ClientCommand"("incidentId");

-- AddForeignKey
ALTER TABLE "IncidentSnapshot" ADD CONSTRAINT "IncidentSnapshot_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientCommand" ADD CONSTRAINT "ClientCommand_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
