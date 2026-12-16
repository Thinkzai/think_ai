ALTER TABLE "CopilotResponseRecord" ADD COLUMN "latencyMs" INTEGER;
ALTER TABLE "CopilotResponseRecord" ADD CONSTRAINT "CopilotResponseRecord_latencyMs_check" CHECK ("latencyMs" IS NULL OR "latencyMs" >= 0);
