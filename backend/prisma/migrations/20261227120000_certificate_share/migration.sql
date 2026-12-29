-- J19: certificate share links. Additive only: existing certificates stay unshared.
ALTER TABLE "Certificate" ADD COLUMN IF NOT EXISTS "shareToken" TEXT;
ALTER TABLE "Certificate" ADD COLUMN IF NOT EXISTS "sharedAt" TIMESTAMP(3);
ALTER TABLE "Certificate" ADD COLUMN IF NOT EXISTS "shareExpiresAt" TIMESTAMP(3);
ALTER TABLE "Certificate" ADD COLUMN IF NOT EXISTS "shareViews" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS "Certificate_shareToken_key" ON "Certificate"("shareToken");
