-- An explicit staff grading deadline; existing submissions remain undated.
ALTER TABLE "AssessmentSubmission" ADD COLUMN "gradingDeadline" TIMESTAMP(3);

CREATE INDEX "AssessmentSubmission_gradingDeadline_submittedAt_idx"
  ON "AssessmentSubmission"("gradingDeadline", "submittedAt");
