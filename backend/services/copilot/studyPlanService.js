const { createHash } = require("node:crypto");
const { loadLearningSignals } = require("./recommendationService");

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PLANS = 1000;

function buildStudyPlan({ enrollments, interactions }) {
    const discussed = new Set(interactions.map(({ lessonId }) => lessonId));
    const candidates = new Map();
    for (const { batch, lessonProgress, assessmentSubmissions } of enrollments) {
        const course = batch.course;
        const progress = new Map(lessonProgress.map((row) => [row.lessonId, row]));
        // loadLearningSignals returns newest submissions first. Keep the latest
        // attempt; an older failed attempt must not override a successful retake.
        const scores = new Map();
        for (const row of assessmentSubmissions) {
            if (!scores.has(row.assessmentId)) scores.set(row.assessmentId, row.percentage);
        }
        for (const module of course.modules) {
            const weak = module.assessments.some(({ id, passPercentage }) =>
                scores.has(id) && scores.get(id) < passPercentage
            );
            for (const lesson of module.lessons) {
                const activity = progress.get(lesson.id);
                const unfinished = !activity?.completed;
                const started = unfinished && activity?.watchedSeconds > 0;
                const revisited = discussed.has(lesson.id);
                const score = 100 * Number(weak) + 40 * Number(unfinished)
                    + 20 * Number(started) + 10 * Number(revisited);
                const reason = weak ? "Review for an assessment below the pass mark."
                    : started ? "Resume a lesson you already started."
                    : unfinished ? "Continue with an unfinished lesson."
                    : revisited ? "Review a lesson you discussed with Copilot."
                    : "Refresh a lesson you have completed.";
                const item = { lessonId: lesson.id, courseId: course.id, title: lesson.title, reason, score };
                if (!candidates.has(lesson.id) || candidates.get(lesson.id).score < score) {
                    candidates.set(lesson.id, item);
                }
            }
        }
    }
    return [...candidates.values()].sort((a, b) => b.score - a.score)
        .slice(0, 5).map(({ score, ...lesson }, index) => ({ ...lesson, position: index + 1 }));
}

function createStudyPlanService(load = loadLearningSignals, now = Date.now) {
    const cache = new Map();
    return async function studyPlan(user) {
        const signals = await load(user);
        // A newly graded attempt changes the revision, even if its score matches.
        const revision = createHash("sha256").update(JSON.stringify(signals)).digest("hex");
        const cached = cache.get(user.id);
        if (cached?.revision === revision && cached.expiresAt > now()) return cached.plan;
        const plan = buildStudyPlan(signals);
        cache.delete(user.id);
        if (cache.size >= MAX_PLANS) cache.delete(cache.keys().next().value);
        cache.set(user.id, { revision, plan, expiresAt: now() + TTL_MS });
        return plan;
    };
}

module.exports = { buildStudyPlan, createStudyPlanService, studyPlan: createStudyPlanService() };
