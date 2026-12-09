/*
 * Copilot context provider.
 *
 * Builds the lesson context sent to the model with a question. This default
 * provider reads prepared lesson context and builds it on a cache miss.
 *
 * Security: learners only get context for lessons in courses they have an
 * active, unlocked enrollment in; staff can use any lesson.
 *
 * Caching: results are cached per lesson and keyed on the lesson's updatedAt,
 * so an edited lesson is never served stale; invalidateLesson() clears it.
 */
const prisma = require("../../config/database");
const { CopilotError } = require("./llmClient");

const { createLessonContextPipeline, MAX_CONTEXT_BYTES } = require("./lessonContextPipeline");
const CACHE_TTL_MS = Number(process.env.COPILOT_CONTEXT_TTL_MS) || 10 * 60 * 1000;
const { accessibleEnrollmentStatuses } = require("../../lms/enrollmentAccess");
const STAFF = new Set(["ADMIN", "SUPERADMIN", "INSTRUCTOR", "TA"]);

const pipeline = createLessonContextPipeline({ prisma, ttlMs: CACHE_TTL_MS });
const stats = { hits: 0, misses: 0 };

const isStaff = (user) => STAFF.has(String(user?.role || "").toUpperCase());

async function assertLessonAccess(user, courseId) {
    if (isStaff(user)) return;
    const enrollment = await prisma.enrollment.findFirst({
        where: {
            studentEmail: { equals: user.email, mode: "insensitive" },
            courseAccess: true,
            enrollmentStatus: { in: accessibleEnrollmentStatuses, mode: "insensitive" },
            batch: { courseId, status: "ACTIVE", course: { status: "ACTIVE" } },
        },
        select: { id: true },
    });
    if (!enrollment) {
        throw new CopilotError(403, "NOT_ENROLLED", "You need an active enrollment in this course to ask about it.");
    }
}

/** Default provider: lesson + module + course text. */
async function lessonContextProvider({ lessonId, user }) {
    const head = await prisma.lesson.findUnique({
        where: { id: lessonId },
        select: { id: true, updatedAt: true, module: { select: { courseId: true } } },
    });
    if (!head) throw new CopilotError(404, "LESSON_NOT_FOUND", "Lesson not found.");

    await assertLessonAccess(user, head.module.courseId);

    const prepared = await pipeline.readDetails(lessonId, head.updatedAt);
    if (prepared !== null) {
        stats.hits += 1;
        return prepared;
    }

    stats.misses += 1;
    const context = await pipeline.prepare(lessonId);
    if (context === null) throw new CopilotError(404, "LESSON_NOT_FOUND", "Lesson not found.");
    return context;
}

let provider = lessonContextProvider;

/**
 * Returns the reference text and quality report for a question.
 * @param {{ lessonId?: number, contextType: string, user: object }} input
 */
async function getContext({ lessonId, contextType, user }) {
    if (!lessonId) return { context: "", quality: null };
    const result = await provider({ lessonId, contextType, user });
    return typeof result === "string" ? { context: result, quality: null } : result;
}

function invalidateLesson(lessonId) {
    pipeline.invalidate(lessonId);
}

function setContextProvider(fn) {
    provider = fn || lessonContextProvider;
}

function getCacheStats() {
    return { ...stats, size: pipeline.size() };
}

function resetForTests() {
    pipeline.reset();
    stats.hits = 0;
    stats.misses = 0;
    provider = lessonContextProvider;
}

module.exports = {
    getContext,
    invalidateLesson,
    setContextProvider,
    getCacheStats,
    resetForTests,
    MAX_CONTEXT_CHARS: MAX_CONTEXT_BYTES,
    prepareLessonContext: pipeline.schedule,
};
