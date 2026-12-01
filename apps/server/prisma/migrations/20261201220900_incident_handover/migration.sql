ALTER TABLE "Session"
ADD COLUMN "inviteId" UUID;

CREATE TABLE "HandoverOffer" (
    "id" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "fromParticipantId" UUID NOT NULL,
    "targetParticipantId" UUID,
    "targetInviteId" UUID,
    "note" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" BIGINT NOT NULL,
    "respondedAt" BIGINT,

    CONSTRAINT "HandoverOffer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "HandoverOffer_incidentId_status_idx"
ON "HandoverOffer"("incidentId", "status");
CREATE INDEX "HandoverOffer_targetParticipantId_status_idx"
ON "HandoverOffer"("targetParticipantId", "status");
CREATE INDEX "HandoverOffer_targetInviteId_status_idx"
ON "HandoverOffer"("targetInviteId", "status");
