-- Database rules that schema.prisma cannot describe, for EXISTING databases.
--
-- New databases get these from 20260801000000_baseline. Existing databases
-- (staging, production) mark the baseline as applied without running it, so
-- `npm run db:baseline-plan` appends this file to baseline-catchup.sql.
--
-- Safe to run more than once. It only adds what is missing and never deletes
-- data. Originally created by 20261202020000_copilot_analytics_quality.

-- 1. Copilot feedback ratings are thumbs up (1) or thumbs down (-1) only.
--    Skipped when the table already has a CHECK rule on "feedbackRating"
--    (under any name). Existing rows that break the rule are reported, not
--    changed: the rule then applies to new rows only.
DO $$
BEGIN
  IF to_regclass('public."CopilotInteraction"') IS NULL THEN
    RAISE NOTICE 'CopilotInteraction table not found; rating rule skipped.';
  ELSIF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public."CopilotInteraction"'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%"feedbackRating"%'
  ) THEN
    RAISE NOTICE 'CopilotInteraction already has a feedbackRating CHECK rule; left as it is.';
  ELSE
    ALTER TABLE "CopilotInteraction"
      ADD CONSTRAINT "CopilotInteraction_rating_check" CHECK ("feedbackRating" IN (-1, 1)) NOT VALID;
    BEGIN
      ALTER TABLE "CopilotInteraction" VALIDATE CONSTRAINT "CopilotInteraction_rating_check";
    EXCEPTION WHEN check_violation THEN
      RAISE WARNING 'Some CopilotInteraction rows have feedbackRating other than -1 or 1. The rule applies to new rows; review the old ones with: SELECT id, "feedbackRating" FROM "CopilotInteraction" WHERE "feedbackRating" NOT IN (-1, 1);';
    END;
  END IF;
END $$;

-- 2. Keep Lesson."notesUpdatedAt" in step with Lesson."content" (used by
--    Copilot lesson-quality checks to see how fresh the notes are).
CREATE OR REPLACE FUNCTION copilot_touch_lesson_notes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."content" IS NOT NULL THEN NEW."notesUpdatedAt" := CURRENT_TIMESTAMP; END IF;
  ELSIF NEW."content" IS DISTINCT FROM OLD."content" THEN
    NEW."notesUpdatedAt" := CASE WHEN NEW."content" IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS copilot_lesson_notes_updated ON "Lesson";
CREATE TRIGGER copilot_lesson_notes_updated BEFORE INSERT OR UPDATE OF "content"
ON "Lesson" FOR EACH ROW EXECUTE FUNCTION copilot_touch_lesson_notes();

-- 3. Lessons that already have notes but no "notesUpdatedAt" get their
--    creation time, as the original migration did. Other rows are untouched.
UPDATE "Lesson" SET "notesUpdatedAt" = "createdAt"
WHERE "content" IS NOT NULL AND "notesUpdatedAt" IS NULL;
