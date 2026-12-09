const prisma = require("../../config/database");
const { accessibleEnrollmentStatuses } = require("../../lms/enrollmentAccess");

function rankLessons(enrollments, interactions = []) {
    const asked = new Set(interactions.map((entry) => entry.lessonId));
    const candidates = new Map();
    for (const enrollment of enrollments) {
        const course = enrollment.batch.course;
        const completed = new Set(enrollment.lessonProgress.filter((entry) => entry.completed).map((entry) => entry.lessonId));
        const latest = new Map();
        for (const submission of enrollment.assessmentSubmissions) {
            if (!latest.has(submission.assessmentId)) latest.set(submission.assessmentId, submission);
        }
        for (const module of course.modules) {
            const weak = module.assessments.some((assessment) => {
                const result = latest.get(assessment.id);
                return result && Number.isFinite(result.percentage) && result.percentage < assessment.passPercentage;
            });
            for (const lesson of module.lessons) {
                const review = completed.has(lesson.id);
                const discussed = asked.has(lesson.id);
                if (review && !weak && !discussed) continue;
                const score = (weak ? 100 : 0) + (discussed ? 50 : 0) + (!review ? 10 : 0);
                const reason = weak ? "Review this module because your latest assessment score was below its pass mark."
                    : discussed ? "Revisit a lesson you recently discussed with Copilot."
                    : "Continue with an unfinished lesson in your enrolled course.";
                const item = { lessonId: lesson.id, courseId: course.id, title: lesson.title, courseTitle: course.title, reason, score };
                if ((candidates.get(lesson.id)?.score ?? -1) < score) candidates.set(lesson.id, item);
            }
        }
    }
    const results = [...candidates.values()].sort((a, b) => b.score - a.score);
    return results.length < 3 ? [] : results.slice(0, 3).map(({ score, ...item }) => item);
}

async function loadLearningSignals(user) {
    const enrollments = await prisma.enrollment.findMany({
        where: { studentEmail: { equals: user.email, mode: "insensitive" }, courseAccess: true, batch: { status: "ACTIVE", course: { status: "ACTIVE" } }, enrollmentStatus: { in: accessibleEnrollmentStatuses, mode: "insensitive" } },
        orderBy: [{ enrolledAt: "desc" }, { id: "desc" }],
        select: {
            id: true,
            lessonProgress: { select: { lessonId: true, completed: true, watchedSeconds: true } },
            batch: { select: { course: { select: {
                id: true, title: true,
                modules: { orderBy: [{ order: "asc" }, { id: "asc" }], select: {
                    assessments: { where: { status: "ACTIVE" }, select: { id: true, passPercentage: true } },
                    lessons: { orderBy: [{ order: "asc" }, { id: "asc" }], select: { id: true, title: true } },
                } },
            } } } },
        },
    });
    // Match the Course Player when a learner has multiple enrollments.
    const byCourse = new Map();
    for (const enrollment of enrollments) {
        const courseId = enrollment.batch.course.id;
        if (!byCourse.has(courseId)) byCourse.set(courseId, { ...enrollment, assessmentSubmissions: [] });
    }
    const selected = [...byCourse.values()];
    if (!selected.length) return { enrollments: [], interactions: [] };
    const enrollmentIds = selected.map((entry) => entry.id);
    const [scores, interactions] = await Promise.all([
        prisma.$queryRaw`
            SELECT DISTINCT ON ("enrollmentId", "assessmentId")
              "enrollmentId", "assessmentId", "percentage", "id"
            FROM "AssessmentSubmission"
            WHERE "enrollmentId" = ANY(${enrollmentIds}::integer[])
              AND "status" IN ('GRADED', 'COMPLETED')
              AND "percentage" IS NOT NULL
            ORDER BY "enrollmentId", "assessmentId", "submittedAt" DESC, "id" DESC
        `,
        prisma.copilotLessonActivity.findMany({
            where: { userId: user.id },
            orderBy: [{ lastDiscussedAt: "desc" }, { lessonId: "asc" }],
            take: 50,
            select: { lessonId: true },
        }),
    ]);
    const byId = new Map(selected.map((entry) => [entry.id, entry]));
    for (const score of scores) byId.get(score.enrollmentId)?.assessmentSubmissions.push(score);
    return { enrollments: selected, interactions };
}

async function recommendations(user) {
    const { enrollments, interactions } = await loadLearningSignals(user);
    return rankLessons(enrollments, interactions);
}

async function recordLessonDiscussion(userId, lessonId) {
    await prisma.copilotLessonActivity.upsert({
        where: { userId_lessonId: { userId, lessonId } },
        create: { userId, lessonId },
        update: { lastDiscussedAt: new Date() },
    });
}

module.exports = { rankLessons, recommendations, loadLearningSignals, recordLessonDiscussion };
