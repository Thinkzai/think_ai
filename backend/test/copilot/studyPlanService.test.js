require("./lmsHarness");
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildStudyPlan, createStudyPlanService } = require("../../services/copilot/studyPlanService");

function fixture() {
    return { interactions: [], enrollments: [{
        id: 1, lessonProgress: [], assessmentSubmissions: [], batch: { course: { id: 100, modules: [
            { lessons: [1, 2, 3, 4, 5].map((id) => ({ id, title: "Lesson " + id })), assessments: [] },
            { lessons: [{ id: 6, title: "Review" }], assessments: [{ id: 9, passPercentage: 70 }] },
        ] } },
    }] };
}

for (const [name, modify, ids] of [
    ["new learner has no plan before enrolling", (f) => { f.enrollments = []; }, []],
    ["new enrollment returns five ordered lessons", () => {}, [1, 2, 3, 4, 5]],
    ["weak score prioritizes its module", (_, e) => e.assessmentSubmissions.push({ assessmentId: 9, percentage: 40 }), [6, 1, 2, 3, 4]],
    ["perfect score does not prioritize review", (_, e) => e.assessmentSubmissions.push({ assessmentId: 9, percentage: 100 }), [1, 2, 3, 4, 5]],
    ["score at the pass mark passes", (_, e) => e.assessmentSubmissions.push({ assessmentId: 9, percentage: 70 }), [1, 2, 3, 4, 5]],
    ["completed lessons sort lower", (_, e) => e.lessonProgress.push({ lessonId: 1, completed: true }), [2, 3, 4, 5, 6]],
    ["watched time prioritizes resuming work", (_, e) => e.lessonProgress.push({ lessonId: 4, watchedSeconds: 120 }), [4, 1, 2, 3, 5]],
    ["Copilot discussion changes the order", (f) => f.interactions.push({ lessonId: 5 }), [5, 1, 2, 3, 4]],
    ["short course only returns available lessons", (_, e) => e.batch.course.modules.splice(0, 1), [6]],
]) {
    test(name, () => {
        const signals = fixture();
        modify(signals, signals.enrollments[0]);
        const items = buildStudyPlan(signals);
        assert.deepEqual(items.map((item) => item.lessonId), ids);
        items.forEach((item, i) => {
            assert.equal(item.position, i + 1);
            assert.ok(item.reason);
        });
    });
}

test("cache reuses a plan while inputs match", async () => {
    const plan = createStudyPlanService(async () => fixture(), () => 0);
    assert.strictEqual(await plan({ id: 1 }), await plan({ id: 1 }));
});
test("cache expires after a day and isolates users", async () => {
    let time = 0;
    const plan = createStudyPlanService(async () => fixture(), () => time);
    const first = await plan({ id: 1 });
    assert.notStrictEqual(await plan({ id: 2 }), first);
    time = 86400000;
    assert.notStrictEqual(await plan({ id: 1 }), first);
});
test("new assessment invalidates the active plan", async () => {
    const signals = fixture();
    const plan = createStudyPlanService(async () => signals, () => 0);
    const prior = await plan({ id: 1 });
    signals.enrollments[0].assessmentSubmissions.push({ id: 3, assessmentId: 9, percentage: 25 });
    assert.equal(prior[0].lessonId, 1);
    assert.equal((await plan({ id: 1 }))[0].lessonId, 6);
});

test("latest successful retake is not overwritten by an older failure", () => {
    const signals = fixture();
    signals.enrollments[0].assessmentSubmissions = [
        { assessmentId: 9, percentage: 100 }, { assessmentId: 9, percentage: 10 },
    ];
    assert.equal(buildStudyPlan(signals)[0].lessonId, 1);
});

test("latest failed retake takes precedence over an older pass", () => {
    const signals = fixture();
    signals.enrollments[0].assessmentSubmissions = [
        { assessmentId: 9, percentage: 10 }, { assessmentId: 9, percentage: 100 },
    ];
    assert.equal(buildStudyPlan(signals)[0].lessonId, 6);
});

test("multiple enrollments in the same course produce distinct plan lessons", () => {
    const signals = fixture();
    signals.enrollments.push(structuredClone(signals.enrollments[0]));
    const plan = buildStudyPlan(signals);
    assert.equal(plan.length, 5);
    assert.equal(new Set(plan.map(row => row.lessonId)).size, 5);
    assert.deepEqual(plan.map(row => row.position), [1, 2, 3, 4, 5]);
});
