ALTER TABLE "CopilotResponseRecord" ADD COLUMN "promptTokens" INTEGER, ADD COLUMN "completionTokens" INTEGER;
ALTER TABLE "CopilotResponseRecord" ADD CONSTRAINT "CopilotResponseRecord_promptTokens_check" CHECK ("promptTokens" IS NULL OR "promptTokens" >= 0);
ALTER TABLE "CopilotResponseRecord" ADD CONSTRAINT "CopilotResponseRecord_completionTokens_check" CHECK ("completionTokens" IS NULL OR "completionTokens" >= 0);
