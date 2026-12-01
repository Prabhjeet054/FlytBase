ALTER TABLE "Invite"
ADD COLUMN "codeHash" TEXT,
ADD COLUMN "defaultRole" TEXT NOT NULL DEFAULT 'field';

CREATE UNIQUE INDEX "Invite_tokenHash_key" ON "Invite"("tokenHash");
CREATE UNIQUE INDEX "Invite_codeHash_key" ON "Invite"("codeHash");

CREATE TABLE "JoinCodeRateLimit" (
    "ipHash" TEXT NOT NULL,
    "windowStartedAt" BIGINT NOT NULL,
    "attempts" INTEGER NOT NULL,
    "lockedUntil" BIGINT,
    CONSTRAINT "JoinCodeRateLimit_pkey" PRIMARY KEY ("ipHash")
);
