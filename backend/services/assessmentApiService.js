// J11: assessment questions, results and analytics. Learner start/submit and
// the auto-grading worker live in the LMS module (lms/service.js): submit
// stores answers as GRADING, the worker grades MCQ and runs coding test cases,
// then marks the attempt GRADED or FAILED. This service reads those results.
const prisma = require("../config/database");

const STAFF_ROLES = new Set(["admin", "superadmin", "instructor", "ta"]);
/** Attempt statuses with a final score. Legacy rows used SUBMITTED. */
const SCORED_STATUSES = ["GRADED", "SUBMITTED"];
const ACTIVE_ENROLLMENT = ["ENROLLED", "ACTIVE"];

class AssessmentApiError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isStaff = (user) => STAFF_ROLES.has(roleOf(user));
const round = (n) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n * 100) / 100);
const isScored = (s) => SCORED_STATUSES.includes(s.status) && s.percentage !== null && s.percentage !== undefined;

async function loadAssessment(id, { withQuestions = false } = {}) {
    const assessment = await prisma.assessment.findUnique({
        where: { id },
        include: {
            module: { select: { id: true, courseId: true } },
            ...(withQuestions
                ? { questions: { orderBy: [{ order: "asc" }, { id: "asc" }], include: { options: { orderBy: { id: "asc" } }, codingTestCases: { orderBy: { id: "asc" } } } } }
                : {}),
        },
    });
    if (!assessment) throw new AssessmentApiError(404, "ASSESSMENT_NOT_FOUND", "Assessment not found");
    return assessment;
}

/** Questions that already have attempts must keep their marks and answer key. */
async function assertNoAttempts(assessmentId, action) {
    const attempts = await prisma.assessmentSubmission.count({ where: { assessmentId } });
    if (attempts > 0) {
        throw new AssessmentApiError(409, "ASSESSMENT_HAS_ATTEMPTS", `Learners have already attempted this assessment, so you cannot ${action}. Create a new assessment instead.`, {
            details: { attempts },
        });
    }
}

/** totalMarks always equals the sum of question marks. */
async function syncTotalMarks(tx, assessmentId) {
    const questions = await tx.question.findMany({ where: { assessmentId }, select: { marks: true } });
    const totalMarks = questions.reduce((sum, q) => sum + Math.max(0, Number(q.marks) || 0), 0);
    await tx.assessment.update({ where: { id: assessmentId }, data: { totalMarks } });
    return totalMarks;
}

const questionInclude = { options: { orderBy: { id: "asc" } }, codingTestCases: { orderBy: { id: "asc" } } };

function checkType(assessment, questionType) {
    if (assessment.type && assessment.type !== questionType) {
        throw new AssessmentApiError(400, "VALIDATION_ERROR", `This is a ${assessment.type} assessment, so questionType must be ${assessment.type}.`, { field: "questionType" });
    }
}

// ---------------------------------------------------------------- questions

async function addQuestion(assessmentId, input) {
    const assessment = await loadAssessment(assessmentId);
    checkType(assessment, input.questionType);
    await assertNoAttempts(assessmentId, "add questions");

    return prisma.$transaction(async (tx) => {
        let order = input.order;
        if (order === undefined) {
            const last = await tx.question.findFirst({ where: { assessmentId }, orderBy: { order: "desc" }, select: { order: true } });
            order = last ? last.order + 1 : 1;
        }
        const { options, testCases, ...fields } = input;
        const question = await tx.question.create({
            data: {
                ...fields,
                order,
                assessmentId,
                ...(options ? { options: { create: options } } : {}),
                ...(testCases ? { codingTestCases: { create: testCases } } : {}),
            },
            include: questionInclude,
        });
        const totalMarks = await syncTotalMarks(tx, assessmentId);
        return { question, totalMarks };
    });
}

const GRADING_FIELDS = ["marks", "options", "testCases", "supportedLanguages"];

async function updateQuestion(assessmentId, questionId, input) {
    await loadAssessment(assessmentId);
    const question = await prisma.question.findUnique({ where: { id: questionId }, include: questionInclude });
    if (!question || question.assessmentId !== assessmentId) throw new AssessmentApiError(404, "QUESTION_NOT_FOUND", "Question not found");
    if (input.options && question.questionType !== "MCQ") throw new AssessmentApiError(400, "VALIDATION_ERROR", "Only MCQ questions have options.", { field: "options" });
    if (input.testCases && question.questionType !== "CODING") throw new AssessmentApiError(400, "VALIDATION_ERROR", "Only CODING questions have test cases.", { field: "testCases" });
    // Wording fixes are always fine; marks and the answer key are locked once learners have attempts.
    if (GRADING_FIELDS.some((f) => input[f] !== undefined)) await assertNoAttempts(assessmentId, "change marks, options or test cases");

    return prisma.$transaction(async (tx) => {
        const { options, testCases, ...fields } = input;
        if (options) {
            await tx.option.deleteMany({ where: { questionId } });
            await tx.option.createMany({ data: options.map((o) => ({ ...o, questionId })) });
        }
        if (testCases) {
            await tx.codingTestCase.deleteMany({ where: { questionId } });
            await tx.codingTestCase.createMany({ data: testCases.map((t) => ({ ...t, questionId })) });
        }
        const updated = await tx.question.update({ where: { id: questionId }, data: fields, include: questionInclude });
        const totalMarks = fields.marks !== undefined ? await syncTotalMarks(tx, assessmentId) : undefined;
        return { question: updated, totalMarks };
    });
}

async function deleteQuestion(assessmentId, questionId) {
    await loadAssessment(assessmentId);
    const question = await prisma.question.findUnique({ where: { id: questionId }, select: { id: true, assessmentId: true } });
    if (!question || question.assessmentId !== assessmentId) throw new AssessmentApiError(404, "QUESTION_NOT_FOUND", "Question not found");
    await assertNoAttempts(assessmentId, "delete questions");
    return prisma.$transaction(async (tx) => {
        await tx.question.delete({ where: { id: questionId } });
        return { totalMarks: await syncTotalMarks(tx, assessmentId) };
    });
}

// ---------------------------------------------------------------- results

function passed(attempt, assessment) {
    return isScored(attempt) ? attempt.percentage >= assessment.passPercentage : null;
}

function attemptSummary(a, assessment) {
    return {
        attemptId: a.id,
        enrollmentId: a.enrollmentId,
        status: a.status,
        score: a.score,
        totalMarks: a.totalMarks,
        percentage: round(a.percentage),
        passed: passed(a, assessment),
        startedAt: a.startedAt,
        submittedAt: a.status === "IN_PROGRESS" ? null : a.submittedAt,
        gradedAt: a.gradedAt ?? null,
        ...(a.enrollment ? { studentName: a.enrollment.studentName, studentEmail: a.enrollment.studentEmail } : {}),
    };
}

/** Per-question breakdown. Answer keys are only shown for scored attempts. */
function breakdown(assessment, attempt) {
    return assessment.questions.map((q) => {
        const answer = (attempt.answers || []).find((a) => a.questionId === q.id);
        const chosen = q.options.find((o) => o.id === answer?.selectedOptionId);
        return {
            questionId: q.id,
            questionType: q.questionType,
            text: q.questionText,
            marks: q.marks,
            marksObtained: answer?.marksObtained ?? 0,
            isCorrect: answer?.isCorrect ?? false,
            yourAnswer: chosen?.optionText ?? (answer?.code ? "Code submitted" : answer?.answerText ?? null),
            correctAnswer:
                q.questionType === "CODING"
                    ? `Checked against ${q.codingTestCases.length} test case(s)`
                    : q.options.filter((o) => o.isCorrect).map((o) => o.optionText).join(", "),
            explanation: q.explanation ?? null,
        };
    });
}

/**
 * Learners: their own attempts, attempts left, and the breakdown of the latest
 * scored attempt. Staff: everyone's attempts (or one enrollment's in detail).
 */
async function getResults(assessmentId, user, { enrollmentId, status, page = 1, limit = 50 } = {}) {
    const assessment = await loadAssessment(assessmentId, { withQuestions: true });
    const head = {
        assessmentId: assessment.id,
        title: assessment.title,
        type: assessment.type,
        totalMarks: assessment.totalMarks,
        passPercentage: assessment.passPercentage,
        maxAttempts: assessment.maxAttempts,
    };

    let enrollmentIds;
    if (!isStaff(user)) {
        const mine = await prisma.enrollment.findMany({
            where: { studentEmail: { equals: String(user.email), mode: "insensitive" }, batch: { courseId: assessment.module.courseId } },
            select: { id: true, enrollmentStatus: true },
        });
        if (mine.length === 0) throw new AssessmentApiError(403, "NOT_ENROLLED", "You are not enrolled in the course of this assessment.");
        enrollmentIds = mine.map((e) => e.id);
        if (enrollmentId && !enrollmentIds.includes(enrollmentId)) throw new AssessmentApiError(403, "FORBIDDEN", "You can only see your own results.");
    }
    if (enrollmentId) enrollmentIds = [enrollmentId];

    const where = { assessmentId, ...(enrollmentIds ? { enrollmentId: { in: enrollmentIds } } : {}), ...(status ? { status } : {}) };
    const detailed = Boolean(enrollmentIds);
    const [attempts, total] = await Promise.all([
        prisma.assessmentSubmission.findMany({
            where,
            orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
            ...(detailed ? {} : { skip: (page - 1) * limit, take: limit }),
            include: {
                enrollment: { select: { studentName: true, studentEmail: true } },
                ...(detailed ? { answers: true } : {}),
            },
        }),
        prisma.assessmentSubmission.count({ where }),
    ]);

    if (!detailed) {
        return { ...head, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }, attempts: attempts.map((a) => attemptSummary(a, assessment)) };
    }

    const scored = attempts.filter(isScored);
    const latestScored = scored[0];
    const best = scored.reduce((top, a) => (top === null || a.percentage > top ? a.percentage : top), null);
    return {
        ...head,
        attemptsUsed: total,
        attemptsLeft: Math.max(0, assessment.maxAttempts - total),
        bestPercentage: round(best),
        passed: best === null ? null : best >= assessment.passPercentage,
        pending: attempts.filter((a) => ["IN_PROGRESS", "GRADING", "EVALUATING"].includes(a.status)).map((a) => ({ attemptId: a.id, status: a.status })),
        attempts: attempts.map((a) => attemptSummary(a, assessment)),
        latest: latestScored ? { ...attemptSummary(latestScored, assessment), questions: breakdown(assessment, latestScored) } : null,
    };
}

// ---------------------------------------------------------------- analytics

function median(values) {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function getAnalytics(assessmentId) {
    const assessment = await loadAssessment(assessmentId, { withQuestions: true });
    const attempts = await prisma.assessmentSubmission.findMany({
        where: { assessmentId },
        select: { id: true, enrollmentId: true, status: true, percentage: true, score: true, startedAt: true, submittedAt: true, answers: { select: { questionId: true, selectedOptionId: true, isCorrect: true, marksObtained: true } } },
    });

    const byStatus = {};
    for (const a of attempts) byStatus[a.status] = (byStatus[a.status] || 0) + 1;
    const scored = attempts.filter(isScored);
    const pct = scored.map((a) => a.percentage);
    const passCount = scored.filter((a) => a.percentage >= assessment.passPercentage).length;

    // Each learner's best attempt decides whether they passed.
    const bestByLearner = new Map();
    for (const a of scored) bestByLearner.set(a.enrollmentId, Math.max(bestByLearner.get(a.enrollmentId) ?? -1, a.percentage));
    const learnersPassed = [...bestByLearner.values()].filter((p) => p >= assessment.passPercentage).length;

    const buckets = [0, 20, 40, 60, 80].map((from) => ({ range: `${from}-${from + 20}`, count: 0 }));
    for (const p of pct) buckets[Math.min(4, Math.floor(p / 20))].count += 1;

    const durations = scored
        .map((a) => (a.startedAt && a.submittedAt ? (new Date(a.submittedAt) - new Date(a.startedAt)) / 1000 : null))
        .filter((s) => s !== null && s >= 0);

    const questions = assessment.questions.map((q) => {
        const answers = scored.flatMap((a) => a.answers.filter((x) => x.questionId === q.id));
        const answered = answers.filter((x) => x.selectedOptionId !== null && x.selectedOptionId !== undefined || (x.marksObtained ?? 0) > 0 || x.isCorrect);
        const correct = answers.filter((x) => x.isCorrect).length;
        return {
            questionId: q.id,
            questionType: q.questionType,
            text: q.questionText,
            marks: q.marks,
            attempts: answers.length,
            answered: answered.length,
            correct,
            correctRate: answers.length ? round((correct / answers.length) * 100) : null,
            avgMarks: answers.length ? round(answers.reduce((s, x) => s + (x.marksObtained || 0), 0) / answers.length) : null,
            ...(q.questionType === "MCQ"
                ? { options: q.options.map((o) => ({ optionId: o.id, text: o.optionText, isCorrect: o.isCorrect, picked: answers.filter((x) => x.selectedOptionId === o.id).length })) }
                : {}),
        };
    });
    const hardest = questions.filter((q) => q.correctRate !== null).sort((a, b) => a.correctRate - b.correctRate).slice(0, 3).map((q) => q.questionId);

    return {
        assessmentId: assessment.id,
        title: assessment.title,
        type: assessment.type,
        totalMarks: assessment.totalMarks,
        passPercentage: assessment.passPercentage,
        questionCount: assessment.questions.length,
        attempts: { total: attempts.length, scored: scored.length, byStatus },
        learners: { attempted: new Set(attempts.map((a) => a.enrollmentId)).size, scored: bestByLearner.size, passed: learnersPassed },
        scores: {
            average: round(pct.length ? pct.reduce((s, p) => s + p, 0) / pct.length : null),
            median: round(median(pct)),
            highest: round(pct.length ? Math.max(...pct) : null),
            lowest: round(pct.length ? Math.min(...pct) : null),
            passRate: scored.length ? round((passCount / scored.length) * 100) : null,
            passed: passCount,
            failed: scored.length - passCount,
        },
        distribution: buckets,
        averageTimeSeconds: durations.length ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length) : null,
        hardestQuestionIds: hardest,
        questions,
    };
}

module.exports = {
    AssessmentApiError,
    isStaff,
    addQuestion,
    updateQuestion,
    deleteQuestion,
    getResults,
    getAnalytics,
};
