const test = require("node:test");
const assert = require("node:assert/strict");
const { transcriptCoverage, collectQualitySignals, assessContextQuality } = require("../../services/copilot/contextQuality");
const day = 86400000;
const now = 50 * day;
const good = { coverage: 95, notesUpdatedAt: new Date(now - day), questionCount: 2, alignedCount: 2 };

for (const [name, changes, score] of [
    ["all checks pass", {}, 100],
    ["exactly 90 percent fails", { coverage: 90 }, 67],
    ["exactly thirty days fails", { notesUpdatedAt: new Date(now - 30 * day) }, 67],
    ["missing notes fail", { notesUpdatedAt: null }, 67],
    ["missing captions and questions fail", { coverage: null, questionCount: 0, alignedCount: 0 }, 33],
    ["an unrelated question flags the lesson", { alignedCount: 1 }, 67],
]) {
    test(name, () => {
        const result = assessContextQuality({ ...good, ...changes }, now);
        assert.equal(result.score, score);
        assert.equal(result.flagged, score !== 100);
        assert.equal(Boolean(result.issues.length), result.flagged);
    });
}
test("timed cues merge overlapping ranges and clamp at the video duration", () => {
    const transcript = "00:00:00.000 --> 00:00:07.000\nFirst\n\n00:00:06.000 --> 00:00:12.000\nSecond";
    assert.equal(transcriptCoverage(transcript, 10), 100);
});
test("plain transcript coverage is unknown and question alignment uses lesson terms", () => {
    const quality = collectQualitySignals({
        title: "Closure", transcript: "Untimed material", durationSeconds: 10,
        module: { assessments: [{ questions: [{ questionText: "Explain closure" }, { questionText: "Explain photosynthesis" }] }] },
    });
    assert.equal(quality.coverage, null);
    assert.equal(quality.alignedCount, 1);
});
