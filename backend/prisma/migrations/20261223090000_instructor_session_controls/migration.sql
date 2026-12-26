-- Some development databases already have this table from prisma db push.
CREATE TABLE IF NOT EXISTS "InstructorSessionControl" (
  "id" SERIAL NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "checklist" JSONB NOT NULL DEFAULT '[]',
  "controls" JSONB NOT NULL DEFAULT '{}',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "InstructorSessionControl_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InstructorSessionControl_userId_sessionId_key"
  ON "InstructorSessionControl"("userId", "sessionId");
CREATE INDEX IF NOT EXISTS "InstructorSessionControl_sessionId_idx"
  ON "InstructorSessionControl"("sessionId");
