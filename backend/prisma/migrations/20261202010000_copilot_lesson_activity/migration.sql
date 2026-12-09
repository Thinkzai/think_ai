CREATE TABLE "CopilotLessonActivity" (
    "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "lessonId" INTEGER NOT NULL REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "lastDiscussedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CopilotLessonActivity_pkey" PRIMARY KEY ("userId", "lessonId")
);
CREATE INDEX "CopilotLessonActivity_userId_lastDiscussedAt_idx"
    ON "CopilotLessonActivity" ("userId", "lastDiscussedAt");
CREATE INDEX "AssessmentSubmission_latest_score_idx"
    ON "AssessmentSubmission" ("enrollmentId", "assessmentId", "submittedAt" DESC, "id" DESC);
