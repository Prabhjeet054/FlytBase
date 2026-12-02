-- Prompt 27: raw participant samples keep speed, source, and whether they were queued offline.
ALTER TABLE "PositionSample" ADD COLUMN "speed" DOUBLE PRECISION;
ALTER TABLE "PositionSample" ADD COLUMN "source" TEXT;
ALTER TABLE "PositionSample" ADD COLUMN "queued" BOOLEAN NOT NULL DEFAULT false;
