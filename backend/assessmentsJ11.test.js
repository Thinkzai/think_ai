// J11: assessment questions, results and analytics over the real routes and
// auth middleware. The database is an in-memory stub.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j11-assessment-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";

const prisma = require("./config/database");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    2: { id: 2, name: "Inst Ira", email: "ira@x.test", role: "Instructor" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
    8: { id: 8, name: "Outsider", email: "out@x.test", role: "Learner" },
};
const ADMIN = 1, IRA = 2, LEE = 4, TWO = 6, OUT = 8;

let nextId = 1000;
const assessments = {
    1: { id: 1, title: "Java Quiz", type: "MCQ", totalMarks: 3, passPercentage: 60, maxAttempts: 3, status: "ACTIVE", moduleId: 10 },
    2: { id: 2, title: "Fresh Quiz", type: "MCQ", totalMarks: 0, passPercentage: 50, maxAttempts: 2, status: "ACTIVE", moduleId: 10 },
    3: { id: 3, title: "Coding Test", type: "CODING", totalMarks: 0, passPercentage: 50, maxAttempts: 2, status: "ACTIVE", moduleId: 10 },
};
const modules = { 10: { id: 10, courseId: 1 } };
const questions = new Map();
const options = new Map();
const testCases = new Map();
function addQ(q, opts = []) {
    questions.set(q.id, { order: 0, marks: 1, questionType: "MCQ", explanation: null, ...q });
    for (const o of opts) options.set(o.id, { questionId: q.id, ...o });
}
addQ({ id: 11, assessmentId: 1, questionText: "Q1", marks: 1, order: 1, explanation: "Because" }, [{ id: 111, optionText: "A", isCorrect: true }, { id: 112, optionText: "B", isCorrect: false }]);
addQ({ id: 12, assessmentId: 1, questionText: "Q2", marks: 2, order: 2 }, [{ id: 121, optionText: "C", isCorrect: false }, { id: 122, optionText: "D", isCorrect: true }]);

const enrollments = [
    { id: 50, studentName: "Learner Lee", studentEmail: "lee@x.test", batchCourseId: 1, enrollmentStatus: "ENROLLED" },
    { id: 60, studentName: "Learner Two", studentEmail: "two@x.test", batchCourseId: 1, enrollmentStatus: "ENROLLED" },
];
const t0 = new Date("2026-12-20T10:00:00Z");
const at = (min) => new Date(t0.getTime() + min * 60000);
const ans = (qid, opt, correct, marks) => ({ questionId: qid, selectedOptionId: opt, isCorrect: correct, marksObtained: marks });
const submissions = [
    // Lee: failed first (33%), passed second (100%), one more in progress.
    { id: 501, assessmentId: 1, enrollmentId: 50, status: "GRADED", score: 1, totalMarks: 3, percentage: 33.33, startedAt: at(0), submittedAt: at(10), answers: [ans(11, 111, true, 1), ans(12, 121, false, 0)] },
    { id: 502, assessmentId: 1, enrollmentId: 50, status: "GRADED", score: 3, totalMarks: 3, percentage: 100, startedAt: at(20), submittedAt: at(26), answers: [ans(11, 111, true, 1), ans(12, 122, true, 2)] },
    { id: 503, assessmentId: 1, enrollmentId: 50, status: "IN_PROGRESS", score: null, totalMarks: 3, percentage: null, startedAt: at(40), submittedAt: at(40), answers: [] },
    // Two: 0%.
    { id: 601, assessmentId: 1, enrollmentId: 60, status: "GRADED", score: 0, totalMarks: 3, percentage: 0, startedAt: at(0), submittedAt: at(4), answers: [ans(11, 112, false, 0), ans(12, 121, false, 0)] },
];

const qWithKids = (q) => ({
    ...q,
    options: [...options.values()].filter((o) => o.questionId === q.id).sort((a, b) => a.id - b.id),
    codingTestCases: [...testCases.values()].filter((t) => t.questionId === q.id),
});
const enrollmentOf = (id) => enrollments.find((e) => e.id === id);
function matchSub(s, where = {}) {
    if (where.assessmentId !== undefined && s.assessmentId !== where.assessmentId) return false;
    if (where.enrollmentId?.in && !where.enrollmentId.in.includes(s.enrollmentId)) return false;
    if (where.status && s.status !== where.status) return false;
    return true;
}

const saved = {};
function stub(model, method, fn) {
    const target = model ? prisma[model] : prisma;
    saved[`${model || "$"}.${method}`] = target[method];
    target[method] = fn;
}
stub(null, "$transaction", async (fn) => fn(prisma));
stub("user", "findUnique", async ({ where }) => users[where.id] || null);
stub("assessment", "findUnique", async ({ where, include }) => {
    const a = assessments[where.id];
    if (!a) return null;
    return {
        ...a,
        module: modules[a.moduleId],
        ...(include?.questions ? { questions: [...questions.values()].filter((q) => q.assessmentId === a.id).sort((x, y) => x.order - y.order || x.id - y.id).map(qWithKids) } : {}),
    };
});
stub("assessment", "update", async ({ where, data }) => Object.assign(assessments[where.id], data));
stub("assessmentSubmission", "count", async ({ where }) => submissions.filter((s) => matchSub(s, where)).length);
stub("assessmentSubmission", "findMany", async ({ where, skip = 0, take }) =>
    submissions
        .filter((s) => matchSub(s, where))
        .sort((a, b) => b.submittedAt - a.submittedAt || b.id - a.id)
        .slice(skip, take === undefined ? undefined : skip + take)
        .map((s) => ({ ...s, enrollment: enrollmentOf(s.enrollmentId) })));
stub("enrollment", "findMany", async ({ where }) =>
    enrollments.filter((e) => e.studentEmail.toLowerCase() === where.studentEmail.equals.toLowerCase() && e.batchCourseId === where.batch.courseId));
stub("question", "findFirst", async ({ where }) => [...questions.values()].filter((q) => q.assessmentId === where.assessmentId).sort((a, b) => b.order - a.order)[0] || null);
stub("question", "findMany", async ({ where }) => [...questions.values()].filter((q) => q.assessmentId === where.assessmentId));
stub("question", "findUnique", async ({ where }) => (questions.has(where.id) ? qWithKids(questions.get(where.id)) : null));
stub("question", "create", async ({ data }) => {
    const { options: opts, codingTestCases: tcs, ...fields } = data;
    const id = nextId++;
    addQ({ ...fields, id }, (opts?.create || []).map((o) => ({ ...o, id: nextId++ })));
    for (const t of tcs?.create || []) testCases.set(nextId, { id: nextId++, questionId: id, marks: 1, isHidden: false, ...t });
    return qWithKids(questions.get(id));
});
stub("question", "update", async ({ where, data }) => qWithKids(Object.assign(questions.get(where.id), data)));
stub("question", "delete", async ({ where }) => {
    const q = questions.get(where.id);
    questions.delete(where.id);
    return q;
});
stub("option", "deleteMany", async ({ where }) => {
    for (const [id, o] of options) if (o.questionId === where.questionId) options.delete(id);
    return { count: 0 };
});
stub("option", "createMany", async ({ data }) => {
    for (const o of data) options.set(nextId, { id: nextId++, ...o });
    return { count: data.length };
});
stub("codingTestCase", "deleteMany", async ({ where }) => {
    for (const [id, t] of testCases) if (t.questionId === where.questionId) testCases.delete(id);
    return { count: 0 };
});
stub("codingTestCase", "createMany", async ({ data }) => {
    for (const t of data) testCases.set(nextId, { id: nextId++, ...t });
    return { count: data.length };
});

const assessmentApiRoutes = require("./routes/assessmentApiRoutes");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        (model === "$" ? prisma : prisma[model])[method] = fn;
    }
});

let base;
let server;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/assessments", assessmentApiRoutes);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api/assessments`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, body } = {}) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}
const mcq = (extra = {}) => ({ questionText: "Pick one", marks: 2, options: [{ optionText: "Yes", isCorrect: true }, { optionText: "No", isCorrect: false }], ...extra });

// ---------------- questions ----------------

test("TC-J11-01: admin adds an MCQ question; order and totalMarks are set automatically", async () => {
    const r = await call("POST", "/2/questions", { as: ADMIN, body: mcq() });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.questionType, "MCQ");
    assert.equal(r.body.data.order, 1);
    assert.equal(r.body.data.options.length, 2);
    assert.equal(r.body.totalMarks, 2);
    const second = await call("POST", "/2/questions", { as: ADMIN, body: mcq({ marks: 3 }) });
    assert.equal(second.body.data.order, 2);
    assert.equal(assessments[2].totalMarks, 5);
});

test("TC-J11-02: MCQ validation - exactly one correct option, 2+ options, no repeats", async () => {
    for (const [body, field] of [
        [mcq({ options: [{ optionText: "A", isCorrect: true }, { optionText: "B", isCorrect: true }] }), "options"],
        [mcq({ options: [{ optionText: "A", isCorrect: true }] }), "options"],
        [mcq({ options: [{ optionText: "A", isCorrect: true }, { optionText: "a", isCorrect: false }] }), "options"],
        [mcq({ options: undefined }), "options"],
        [mcq({ questionText: "  " }), "questionText"],
        [mcq({ marks: 0 }), "marks"],
        [mcq({ secret: 1 }), undefined],
    ]) {
        const r = await call("POST", "/2/questions", { as: ADMIN, body });
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.equal(r.body.code, "VALIDATION_ERROR");
        if (field) assert.equal(r.body.field, field);
    }
});

test("TC-J11-03: coding questions need test cases and must match the assessment type", async () => {
    const noCases = await call("POST", "/3/questions", { as: ADMIN, body: { questionType: "CODING", questionText: "Max of list" } });
    assert.equal(noCases.body.field, "testCases");
    const ok = await call("POST", "/3/questions", {
        as: ADMIN,
        body: { questionType: "CODING", questionText: "Max of list", marks: 5, supportedLanguages: ["python"], testCases: [{ input: "1 2", expectedOutput: "2" }, { input: "3", expectedOutput: "3", isHidden: true }] },
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.data.codingTestCases.length, 2);
    assert.equal(assessments[3].totalMarks, 5);
    const wrongType = await call("POST", "/2/questions", { as: ADMIN, body: { questionType: "CODING", questionText: "x", testCases: [{ expectedOutput: "1" }] } });
    assert.equal(wrongType.status, 400);
    assert.equal(wrongType.body.field, "questionType");
});

test("TC-J11-04: adding questions is locked once learners have attempts", async () => {
    const r = await call("POST", "/1/questions", { as: ADMIN, body: mcq() });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "ASSESSMENT_HAS_ATTEMPTS");
    assert.equal(r.body.details.attempts, 4);
});

test("TC-J11-05: question writes are admin-only; unknown ids are 404", async () => {
    assert.equal((await call("POST", "/2/questions", { body: mcq() })).status, 401);
    assert.equal((await call("POST", "/2/questions", { as: LEE, body: mcq() })).status, 403);
    assert.equal((await call("POST", "/2/questions", { as: IRA, body: mcq() })).status, 403);
    assert.equal((await call("PATCH", "/1/questions/11", { as: LEE, body: { questionText: "x" } })).status, 403);
    assert.equal((await call("POST", "/999/questions", { as: ADMIN, body: mcq() })).body.code, "ASSESSMENT_NOT_FOUND");
    assert.equal((await call("PATCH", "/2/questions/11", { as: ADMIN, body: { questionText: "x" } })).body.code, "QUESTION_NOT_FOUND");
});

test("TC-J11-06: wording can change after attempts; marks and options cannot", async () => {
    const wording = await call("PATCH", "/1/questions/11", { as: ADMIN, body: { questionText: "Q1 (fixed typo)", explanation: "Clearer" } });
    assert.equal(wording.status, 200);
    assert.equal(wording.body.data.questionText, "Q1 (fixed typo)");
    for (const body of [{ marks: 5 }, { options: [{ optionText: "X", isCorrect: true }, { optionText: "Y", isCorrect: false }] }]) {
        const r = await call("PATCH", "/1/questions/11", { as: ADMIN, body });
        assert.equal(r.status, 409, JSON.stringify(body));
        assert.equal(r.body.code, "ASSESSMENT_HAS_ATTEMPTS");
    }
    assert.equal(questions.get(11).marks, 1);
});

test("TC-J11-07: before attempts, PATCH replaces options and recalculates totalMarks", async () => {
    const qid = [...questions.values()].find((q) => q.assessmentId === 2).id;
    const r = await call("PATCH", `/2/questions/${qid}`, {
        as: ADMIN,
        body: { marks: 4, options: [{ optionText: "One", isCorrect: false }, { optionText: "Two", isCorrect: false }, { optionText: "Three", isCorrect: true }] },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.options.map((o) => o.optionText), ["One", "Two", "Three"]);
    assert.equal(r.body.totalMarks, 7);
    assert.equal((await call("PATCH", `/2/questions/${qid}`, { as: ADMIN, body: {} })).status, 400);
    assert.equal((await call("PATCH", `/2/questions/${qid}`, { as: ADMIN, body: { testCases: [{ expectedOutput: "1" }] } })).body.field, "testCases");
});

test("TC-J11-08: delete a question before attempts; refused after", async () => {
    const qid = [...questions.values()].find((q) => q.assessmentId === 2).id;
    const r = await call("DELETE", `/2/questions/${qid}`, { as: ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.body.totalMarks, 3);
    assert.equal((await call("DELETE", "/1/questions/11", { as: ADMIN })).body.code, "ASSESSMENT_HAS_ATTEMPTS");
    assert.ok(questions.has(11));
});

// ---------------- results ----------------

test("TC-J11-09: a learner sees their own attempts, best score and attempts left", async () => {
    const r = await call("GET", "/1/results", { as: LEE });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.attemptsUsed, 3);
    assert.equal(d.attemptsLeft, 0);
    assert.equal(d.bestPercentage, 100);
    assert.equal(d.passed, true);
    assert.deepEqual(d.pending, [{ attemptId: 503, status: "IN_PROGRESS" }]);
    assert.ok(d.attempts.every((a) => a.enrollmentId === 50));
    assert.deepEqual(d.attempts.map((a) => a.passed), [null, true, false]);
});

test("TC-J11-10: the latest graded attempt has a per-question breakdown with the answer key", async () => {
    const { latest } = (await call("GET", "/1/results", { as: LEE })).body.data;
    assert.equal(latest.attemptId, 502);
    assert.equal(latest.questions.length, 2);
    assert.deepEqual(latest.questions[1], {
        questionId: 12, questionType: "MCQ", text: "Q2", marks: 2, marksObtained: 2, isCorrect: true, yourAnswer: "D", correctAnswer: "D", explanation: null,
    });
});

test("TC-J11-11: learners cannot see others' results or courses they are not in", async () => {
    assert.equal((await call("GET", "/1/results?enrollmentId=60", { as: LEE })).body.code, "FORBIDDEN");
    assert.equal((await call("GET", "/1/results", { as: OUT })).body.code, "NOT_ENROLLED");
    assert.equal((await call("GET", "/1/results")).status, 401);
    const two = (await call("GET", "/1/results", { as: TWO })).body.data;
    assert.equal(two.passed, false);
    assert.equal(two.attemptsLeft, 2);
});

test("TC-J11-12: staff see every attempt (paginated) or one learner in detail", async () => {
    const all = await call("GET", "/1/results?limit=2", { as: IRA });
    assert.equal(all.status, 200);
    assert.equal(all.body.data.pagination.total, 4);
    assert.equal(all.body.data.attempts.length, 2);
    assert.ok(all.body.data.attempts[0].studentEmail);
    const graded = await call("GET", "/1/results?status=graded", { as: ADMIN });
    assert.equal(graded.body.data.pagination.total, 3);
    const one = await call("GET", "/1/results?enrollmentId=60", { as: ADMIN });
    assert.equal(one.body.data.latest.attemptId, 601);
    assert.equal((await call("GET", "/1/results?status=DONE", { as: ADMIN })).status, 400);
    assert.equal((await call("GET", "/999/results", { as: ADMIN })).status, 404);
});

// ---------------- analytics ----------------

test("TC-J11-13: analytics use the assessment's own pass mark, not a fixed 40%", async () => {
    const r = await call("GET", "/1/analytics", { as: IRA });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.passPercentage, 60);
    assert.deepEqual(d.attempts, { total: 4, scored: 3, byStatus: { GRADED: 3, IN_PROGRESS: 1 } });
    assert.equal(d.scores.passed, 1);
    assert.equal(d.scores.failed, 2);
    assert.equal(d.scores.passRate, 33.33);
    assert.equal(d.scores.highest, 100);
    assert.equal(d.scores.lowest, 0);
    assert.equal(d.scores.median, 33.33);
    assert.deepEqual(d.learners, { attempted: 2, scored: 2, passed: 1 });
});

test("TC-J11-14: analytics include distribution, time taken and per-question stats", async () => {
    const d = (await call("GET", "/1/analytics", { as: ADMIN })).body.data;
    assert.deepEqual(d.distribution.map((b) => b.count), [1, 1, 0, 0, 1]);
    assert.equal(d.averageTimeSeconds, Math.round((600 + 360 + 240) / 3));
    const q2 = d.questions.find((q) => q.questionId === 12);
    assert.equal(q2.attempts, 3);
    assert.equal(q2.correct, 1);
    assert.equal(q2.correctRate, 33.33);
    assert.deepEqual(q2.options.map((o) => [o.text, o.picked]), [["C", 2], ["D", 1]]);
    assert.equal(d.hardestQuestionIds[0], 12);
});

test("TC-J11-15: analytics are staff-only and handle an assessment with no attempts", async () => {
    assert.equal((await call("GET", "/1/analytics", { as: LEE })).status, 403);
    assert.equal((await call("GET", "/1/analytics")).status, 401);
    const empty = (await call("GET", "/3/analytics", { as: ADMIN })).body.data;
    assert.equal(empty.attempts.total, 0);
    assert.equal(empty.scores.average, null);
    assert.equal(empty.scores.passRate, null);
    assert.equal(empty.questionCount, 1);
});
