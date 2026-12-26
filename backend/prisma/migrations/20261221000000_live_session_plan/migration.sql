-- Add optional scheduling details without altering existing session or attendance data.
CREATE TABLE IF NOT EXISTS "LiveSessionPlan" (
  "sessionId" TEXT PRIMARY KEY REFERENCES "LiveSession"("id") ON DELETE CASCADE,
  "durationMinutes" INTEGER CHECK ("durationMinutes" IS NULL OR "durationMinutes" BETWEEN 1 AND 1440),
  "participants" JSONB NOT NULL DEFAULT '[]'::jsonb
);
