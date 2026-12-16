CREATE TABLE "CopilotResponseRecord" (
    "id" TEXT NOT NULL,
    "ownerId" INTEGER NOT NULL,
    "feature" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CopilotResponseRecord_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CopilotResponseRecord_ownerId_createdAt_idx" ON "CopilotResponseRecord"("ownerId", "createdAt");

CREATE TABLE "CopilotFeedback" (
    "id" SERIAL NOT NULL,
    "responseId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "rating" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CopilotFeedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CopilotFeedback_rating_check" CHECK ("rating" IN ('up', 'down')),
    CONSTRAINT "CopilotFeedback_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "CopilotResponseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CopilotFeedback_responseId_key" ON "CopilotFeedback"("responseId");
CREATE INDEX "CopilotFeedback_createdAt_idx" ON "CopilotFeedback"("createdAt");
