CREATE TABLE "CopilotDailyBudget" (
    "utcDay" BIGINT NOT NULL,
    "reservedTokens" BIGINT NOT NULL,
    CONSTRAINT "CopilotDailyBudget_pkey" PRIMARY KEY ("utcDay"),
    CONSTRAINT "CopilotDailyBudget_reservedTokens_check" CHECK ("reservedTokens" > 0)
);
