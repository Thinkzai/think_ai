CREATE TABLE "CopilotConfig" (
    "id" INTEGER NOT NULL,
    "settings" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CopilotConfig_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CopilotConfigAudit" (
    "id" SERIAL NOT NULL,
    "actorId" INTEGER NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CopilotConfigAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CopilotConfigAudit_createdAt_idx" ON "CopilotConfigAudit"("createdAt");
