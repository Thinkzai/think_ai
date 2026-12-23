CREATE TABLE "GradingAuditEvent" (
  "id" SERIAL PRIMARY KEY,
  "submissionId" INTEGER NOT NULL,
  "actor" TEXT NOT NULL,
  "aiAssisted" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "GradingAuditEvent_submissionId_createdAt_idx" ON "GradingAuditEvent"("submissionId", "createdAt");
