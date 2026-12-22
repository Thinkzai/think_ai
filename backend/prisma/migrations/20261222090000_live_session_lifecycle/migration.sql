-- J8: live session lifecycle (end time, duration) and Jibri recording link.
-- Additive and idempotent: nothing existing is changed or dropped.

ALTER TABLE "LiveSession" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "LiveSession" ADD COLUMN IF NOT EXISTS "durationMinutes" INTEGER;
ALTER TABLE "LiveSession" ADD COLUMN IF NOT EXISTS "endedAt" TIMESTAMP(3);
ALTER TABLE "LiveSession" ADD COLUMN IF NOT EXISTS "recordingUrl" TEXT;
ALTER TABLE "LiveSession" ADD COLUMN IF NOT EXISTS "recordingReadyAt" TIMESTAMP(3);
