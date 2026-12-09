const h = require("./lmsHarness");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { rankLessons, recommendations } = require("../../services/copilot/recommendationService");
const { recordLessonDiscussion } = require("../../services/copilot/recommendationService");
function rows() {
    return [{
        id: 11, lessonProgress: [], assessmentSubmissions: [],
        batch: { course: { id: 7, title: "Python", modules: [
            { lessons: [{ id: 1, title: "Basics" }, { id: 2, title: "Loops" }], assessments: [{ id: 8, passPercentage: 60 }] },
            { lessons: [{ id: 3, title: "Functions" }, { id: 4, title: "Classes" }], assessments: [] },
        ] } },
    }];
}
test("returns exactly three unique lessons or an empty result", () => {
    assert.equal(rankLessons(rows()).length, 3);
    assert.deepEqual(rankLessons([]), []);
    const data = rows();
    data[0].batch.course.modules = [data[0].batch.course.modules[0]];
    assert.deepEqual(rankLessons(data), []);
});
test("weak assessment modules rank before other lessons", () => {
    const data = rows();
    data[0].assessmentSubmissions = [{ assessmentId: 8, percentage: 20 }, { assessmentId: 8, percentage: 100 }];
    const result = rankLessons(data);
    assert.deepEqual(result.slice(0, 2).map((item) => item.lessonId), [1, 2]);
    assert.match(result[0].reason, /assessment/);
});
test("completion and recent Copilot interactions change recommendations", () => {
    const data = rows();
    data[0].lessonProgress = [{ lessonId: 1, completed: true }];
    assert.equal(rankLessons(data)[0].lessonId, 2);
    const result = rankLessons(data, [{ lessonId: 4 }]);
    assert.equal(result[0].lessonId, 4);
    assert.match(result[0].reason, /Copilot/);
});
test("only signed-in learner enrollments are queried and history is isolated", async () => {
    let query;
    let historyQuery;
    h.db.enrollment.findMany = async (value) => { query = value; return rows(); };
    h.db.$queryRaw = async (_sql, enrollmentIds) => {
        assert.deepEqual(enrollmentIds, [11]);
        return [];
    };
    h.db.copilotLessonActivity.findMany = async (value) => {
        historyQuery = value;
        return [{ lessonId: 4 }];
    };
    assert.equal((await recommendations(h.users[1]))[0].lessonId, 4);
    assert.equal(query.where.studentEmail.equals, h.users[1].email);
    assert.equal(query.where.courseAccess, true);
    assert.deepEqual(query.where.enrollmentStatus.in, ["ENROLLED", "ACTIVE", "COMPLETED"]);
    assert.deepEqual(historyQuery.where, { userId: h.users[1].id });
});

test("stores one activity record per user and lesson", async () => {
    let query;
    h.db.copilotLessonActivity.upsert = async (value) => { query = value; };
    await recordLessonDiscussion(2, 4);
    assert.deepEqual(query.where, { userId_lessonId: { userId: 2, lessonId: 4 } });
    assert.ok(query.update.lastDiscussedAt instanceof Date);
});
