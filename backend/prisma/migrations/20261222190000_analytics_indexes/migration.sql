-- J20: indexes for the analytics aggregations. Additive only; no data changes.
CREATE INDEX IF NOT EXISTS "Enrollment_enrolledAt_idx" ON "Enrollment"("enrolledAt");
CREATE INDEX IF NOT EXISTS "LessonProgress_completed_completedAt_idx" ON "LessonProgress"("completed", "completedAt");
CREATE INDEX IF NOT EXISTS "LessonProgress_updatedAt_idx" ON "LessonProgress"("updatedAt");
CREATE INDEX IF NOT EXISTS "AssessmentSubmission_submittedAt_idx" ON "AssessmentSubmission"("submittedAt");
CREATE INDEX IF NOT EXISTS "Payment_courseId_status_idx" ON "Payment"("courseId", "status");
CREATE INDEX IF NOT EXISTS "AuthToken_type_createdAt_idx" ON "AuthToken"("type", "createdAt");
