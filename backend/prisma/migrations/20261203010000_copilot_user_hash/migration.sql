-- Nullable for existing events; new events record a keyed pseudonymous identity.
ALTER TABLE "CopilotInteraction" ADD COLUMN "userHash" TEXT;
