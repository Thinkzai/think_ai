ALTER TABLE "Lesson" ADD COLUMN "notesUpdatedAt" TIMESTAMP(3);
UPDATE "Lesson" SET "notesUpdatedAt" = "createdAt" WHERE "content" IS NOT NULL;
CREATE FUNCTION copilot_touch_lesson_notes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."content" IS NOT NULL THEN NEW."notesUpdatedAt" := CURRENT_TIMESTAMP; END IF;
  ELSIF NEW."content" IS DISTINCT FROM OLD."content" THEN
    NEW."notesUpdatedAt" := CASE WHEN NEW."content" IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER copilot_lesson_notes_updated BEFORE INSERT OR UPDATE OF "content"
ON "Lesson" FOR EACH ROW EXECUTE FUNCTION copilot_touch_lesson_notes();

CREATE TABLE "CopilotInteraction" (
  "id" UUID PRIMARY KEY,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "lessonId" INTEGER REFERENCES "Lesson"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "questionHash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "tokenCount" INTEGER,
  "latencyMs" INTEGER NOT NULL,
  "feedbackRating" INTEGER,
  CONSTRAINT "CopilotInteraction_rating_check" CHECK ("feedbackRating" IN (-1, 1))
);
CREATE INDEX "CopilotInteraction_createdAt_idx" ON "CopilotInteraction" ("createdAt");
CREATE INDEX "CopilotInteraction_userId_createdAt_idx" ON "CopilotInteraction" ("userId", "createdAt");
