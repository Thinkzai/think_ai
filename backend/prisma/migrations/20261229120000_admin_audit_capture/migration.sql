-- J16: audit log capture. Additive and safe to run twice.
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "actorEmail" TEXT;
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "actorRole" TEXT;
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "method" TEXT;
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "path" TEXT;
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "target" TEXT;
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "statusCode" INTEGER;
ALTER TABLE "AdminAuditLog" ADD COLUMN IF NOT EXISTS "ip" TEXT;

CREATE INDEX IF NOT EXISTS "AdminAuditLog_createdAt_idx" ON "AdminAuditLog"("createdAt");
