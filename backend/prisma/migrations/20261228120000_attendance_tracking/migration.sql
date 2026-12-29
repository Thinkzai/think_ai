-- J18: automatic attendance from live classes.
-- LiveSession.batchId says which batch a class is for (who should attend).
-- AttendanceRecord links to the class and keeps the first join time, minutes
-- late and how the record was made (AUTO, MANUAL or CORRECTED).
-- Adds columns and indexes only; safe to run more than once.

ALTER TABLE "LiveSession" ADD COLUMN IF NOT EXISTS "batchId" INTEGER;

ALTER TABLE "AttendanceRecord" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN IF NOT EXISTS "joinedAt" TIMESTAMP(3);
ALTER TABLE "AttendanceRecord" ADD COLUMN IF NOT EXISTS "lateMinutes" INTEGER;
ALTER TABLE "AttendanceRecord" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'MANUAL';

CREATE INDEX IF NOT EXISTS "LiveSession_batchId_idx" ON "LiveSession"("batchId");
CREATE INDEX IF NOT EXISTS "AttendanceRecord_sessionId_idx" ON "AttendanceRecord"("sessionId");
CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceRecord_sessionId_enrollmentId_key" ON "AttendanceRecord"("sessionId", "enrollmentId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LiveSession_batchId_fkey') THEN
    ALTER TABLE "LiveSession" ADD CONSTRAINT "LiveSession_batchId_fkey"
      FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AttendanceRecord_sessionId_fkey') THEN
    ALTER TABLE "AttendanceRecord" ADD CONSTRAINT "AttendanceRecord_sessionId_fkey"
      FOREIGN KEY ("sessionId") REFERENCES "LiveSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
