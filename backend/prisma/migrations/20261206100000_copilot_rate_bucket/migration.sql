CREATE TABLE "CopilotRateBucket" (
    "userId" INTEGER NOT NULL,
    "windowStart" BIGINT NOT NULL,
    "count" INTEGER NOT NULL,
    CONSTRAINT "CopilotRateBucket_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "CopilotRateBucket_count_check" CHECK ("count" > 0)
);
