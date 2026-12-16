// Unit tests must never initialize Prisma or require a live database.
const databasePath = require.resolve("./config/database");
const unexpectedDatabaseCall = async () => { throw new Error("Unexpected database call in assessment unit test"); };
require.cache[databasePath] = {
    id: databasePath, filename: databasePath, loaded: true,
    exports: { module: { findUnique: unexpectedDatabaseCall }, assessment: { create: unexpectedDatabaseCall } },
};

// BUG_ASSESSMENT_001: POST /api/assessments returned HTTP 500
// ("questionType is not defined") for every valid payload. These tests cover
// the create validator (valid / invalid / boundary) and the unknown-module path.
const test = require("node:test");
const assert = require("node:assert/strict");

const { validateAssessmentCreate } = require("./validations/assessmentValidation");

function run(body) {
    let status = null;
    let payload = null;
    let nextCalled = false;
    const res = {
        status(code) { status = code; return this; },
        json(data) { payload = data; return this; },
    };
    validateAssessmentCreate({ body }, res, () => { nextCalled = true; });
    return { status, payload, nextCalled };
}

const mcq = (overrides = {}) => ({
    questionText: "Which keyword inherits a class in Java?",
    questionType: "MCQ",
    marks: 1,
    order: 1,
    options: [
        { optionText: "extends", isCorrect: true },
        { optionText: "implements", isCorrect: false },
    ],
    ...overrides,
});

const coding = (overrides = {}) => ({
    questionText: "Print the sum of two numbers",
    questionType: "CODING",
    marks: 5,
    testCases: [{ input: "1 2", expectedOutput: "3" }],
    ...overrides,
});

const valid = (overrides = {}) => ({
    title: "Java Fundamentals",
    type: "MCQ",
    totalMarks: 10,
    duration: 30,
    status: "ACTIVE",
    moduleId: 1,
    questions: [mcq()],
    ...overrides,
});

// ---------------- valid payloads ----------------

test("valid MCQ assessment passes validation (was a 500)", () => {
    const r = run(valid());
    assert.equal(r.nextCalled, true);
    assert.equal(r.status, null);
});

test("valid CODING assessment passes validation", () => {
    const r = run(valid({ type: "CODING", questions: [coding()] }));
    assert.equal(r.nextCalled, true);
});

test("numeric fields sent as strings are accepted", () => {
    const r = run(valid({ totalMarks: "10", duration: "30", moduleId: "1", questions: [mcq({ marks: "1" })] }));
    assert.equal(r.nextCalled, true);
});

test("questionType defaults to MCQ when omitted", () => {
    const q = mcq();
    delete q.questionType;
    assert.equal(run(valid({ questions: [q] })).nextCalled, true);
});

test("several questions are each validated without crashing", () => {
    const r = run(valid({ questions: [mcq(), mcq({ questionText: "Second?" }), mcq({ questionText: "Third?" })] }));
    assert.equal(r.nextCalled, true);
});

// ---------------- invalid payloads -> 400 with field errors ----------------

test("empty body returns 400 listing every missing field", () => {
    const r = run({});
    assert.equal(r.status, 400);
    assert.equal(r.nextCalled, false);
    for (const e of ["title is required", "type must be either MCQ or CODING", "totalMarks must be a positive integer", "moduleId must be a positive integer", "questions must contain at least one question"]) {
        assert.ok(r.payload.errors.includes(e), `missing error: ${e}`);
    }
});

test("missing body does not throw", () => {
    let status = null;
    const res = { status(c) { status = c; return this; }, json() { return this; } };
    validateAssessmentCreate({}, res, () => {});
    assert.equal(status, 400);
});

test("MCQ question without options returns 400, not 500", () => {
    const q = mcq();
    delete q.options;
    const r = run(valid({ questions: [q] }));
    assert.equal(r.status, 400);
    assert.ok(r.payload.errors.some((e) => e.includes("questions[0].options")));
});

test("MCQ with a single option returns 400", () => {
    const r = run(valid({ questions: [mcq({ options: [{ optionText: "only", isCorrect: true }] })] }));
    assert.equal(r.status, 400);
});

test("MCQ with no correct option returns 400 with a clear message", () => {
    const r = run(valid({ questions: [mcq({ options: [{ optionText: "a", isCorrect: false }, { optionText: "b", isCorrect: false }] })] }));
    assert.equal(r.status, 400);
    assert.ok(r.payload.errors.some(error => /^questions\[0\](?:\.options)? must have exactly one correct option$/.test(error)));
});

test("MCQ with two correct options returns 400", () => {
    const r = run(valid({ questions: [mcq({ options: [{ optionText: "a", isCorrect: true }, { optionText: "b", isCorrect: true }] })] }));
    assert.equal(r.status, 400);
});

test("option with empty text returns 400", () => {
    const r = run(valid({ questions: [mcq({ options: [{ optionText: " ", isCorrect: true }, { optionText: "b", isCorrect: false }] })] }));
    assert.equal(r.status, 400);
    assert.ok(r.payload.errors.includes("questions[0].options[0].optionText is required"));
});

test("non-boolean isCorrect returns 400", () => {
    const r = run(valid({ questions: [mcq({ options: [{ optionText: "a", isCorrect: "yes" }, { optionText: "b", isCorrect: false }] })] }));
    assert.equal(r.status, 400);
});

test("CODING question without testCases returns 400", () => {
    const q = coding();
    delete q.testCases;
    const r = run(valid({ type: "CODING", questions: [q] }));
    assert.equal(r.status, 400);
    assert.ok(r.payload.errors.includes("Coding question 1 must contain testCases"));
});

test("CODING question with empty testCases returns 400", () => {
    const r = run(valid({ type: "CODING", questions: [coding({ testCases: [] })] }));
    assert.equal(r.status, 400);
});

test("question type must match the assessment type", () => {
    const r = run(valid({ type: "MCQ", questions: [coding()] }));
    assert.equal(r.status, 400);
    assert.ok(r.payload.errors.includes("questions[0].questionType must be MCQ because assessment type is MCQ"));
});

test("unknown questionType returns 400", () => {
    const r = run(valid({ questions: [mcq({ questionType: "ESSAY" })] }));
    assert.equal(r.status, 400);
});

test("invalid status returns 400", () => {
    assert.equal(run(valid({ status: "DRAFT" })).status, 400);
});

// ---------------- boundary values ----------------

test("totalMarks of 0 or negative or decimal is rejected", () => {
    for (const totalMarks of [0, -1, 1.5]) {
        assert.equal(run(valid({ totalMarks })).status, 400, `totalMarks ${totalMarks}`);
    }
});

test("totalMarks of 1 is accepted (lowest valid)", () => {
    assert.equal(run(valid({ totalMarks: 1 })).nextCalled, true);
});

test("question marks of 0 is rejected, 1 accepted", () => {
    assert.equal(run(valid({ questions: [mcq({ marks: 0 })] })).status, 400);
    assert.equal(run(valid({ questions: [mcq({ marks: 1 })] })).nextCalled, true);
});

test("order 0 is accepted, -1 rejected", () => {
    assert.equal(run(valid({ questions: [mcq({ order: 0 })] })).nextCalled, true);
    assert.equal(run(valid({ questions: [mcq({ order: -1 })] })).status, 400);
});

test("duration 0 is rejected; omitted duration is accepted", () => {
    assert.equal(run(valid({ duration: 0 })).status, 400);
    const body = valid();
    delete body.duration;
    assert.equal(run(body).nextCalled, true);
});

test("moduleId 0 or text is rejected", () => {
    assert.equal(run(valid({ moduleId: 0 })).status, 400);
    assert.equal(run(valid({ moduleId: "abc" })).status, 400);
});

test("empty questions array is rejected", () => {
    assert.equal(run(valid({ questions: [] })).status, 400);
});

// ---------------- service: unknown module -> 404 path ----------------

test("service rejects an unknown moduleId with 'Module not found' instead of a Prisma 500", async () => {
    const prisma = require("./config/database");
    const service = require("./services/assessmentService");
    const original = prisma.module.findUnique;
    prisma.module.findUnique = async () => null;
    try {
        await assert.rejects(service.createAssessment(valid({ moduleId: 999999 })), { message: "Module not found" });
    } finally {
        prisma.module.findUnique = original;
    }
});
