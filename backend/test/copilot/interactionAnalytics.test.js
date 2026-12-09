const test = require("node:test");
const assert = require("node:assert/strict");

let writes = [];
let query;
let rows = [];
const dbPath = require.resolve("../../config/database");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
    copilotInteraction: {
        async create({ data }) { writes.push(data); },
        async groupBy(options) { query = options; return rows; },
    },
} };
const { trackInteraction, copilotUsage } = require("../../services/copilot/interactionAnalytics");
const event = { userId: 1, lessonId: 10, question: "private question", kind: "chat", tokenCount: 9, latencyMs: 12 };
const tick = () => new Promise((resolve) => setImmediate(resolve));
test.beforeEach(() => {
    writes = [];
    rows = [];
    process.env.COPILOT_ANALYTICS_HASH_KEY = "test-only";
});
test("response id is returned before the write", async () => {
    const id = trackInteraction(event);
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.equal(writes.length, 0);
    await tick();
    assert.equal(writes[0].id, id);
});
for (const [key, value] of Object.entries({ userId: 1, lessonId: 10, kind: "chat", tokenCount: 9, latencyMs: 12 })) {
    test("writes the " + key, async () => {
        trackInteraction(event);
        await tick();
        assert.equal(writes[0][key], value);
    });
}
test("stores a stable keyed hash and excludes raw text", async () => {
    trackInteraction(event);
    trackInteraction({ ...event, question: " " + event.question });
    await tick();
    assert.match(writes[0].questionHash, /^[a-f0-9]{64}$/);
    assert.equal(writes[0].questionHash, writes[1].questionHash);
    assert.ok(!JSON.stringify(writes).includes(event.question));
});
test("reports an empty date range without events", async () => {
    const report = await copilotUsage(new Date("2026-12-02"));
    assert.deepEqual(report.endpoints, []);
    assert.equal(report.from, "2026-11-02T00:00:00.000Z");
});
test("groups usage by endpoint with latency and feedback", async () => {
    rows = [{ kind: "chat", _count: { _all: 2, feedbackRating: 1 }, _sum: { tokenCount: 19 }, _avg: { latencyMs: 12, feedbackRating: 1 } }];
    const report = await copilotUsage();
    assert.deepEqual(query.by, ["kind"]);
    assert.deepEqual(report.endpoints[0], { kind: "chat", requests: 2, tokens: 19, averageLatencyMs: 12, feedbackCount: 1, averageFeedback: 1 });
});
test("aggregates expose neither user ids nor question hashes", async () => {
    rows = [{ kind: "hint", userId: 1, questionHash: "hash", _count: { _all: 1, feedbackRating: 0 }, _sum: { tokenCount: null }, _avg: { latencyMs: 2, feedbackRating: null } }];
    const { endpoints } = await copilotUsage();
    assert.equal(endpoints[0].tokens, 0);
    assert.equal(endpoints[0].userId, undefined);
    assert.equal(endpoints[0].questionHash, undefined);
});


test("analytics records a stable domain-separated user hash without changing ownership", async () => {
    trackInteraction(event);
    trackInteraction({ ...event, question: 'another question' });
    trackInteraction({ ...event, userId: 2 });
    await tick();
    assert.match(writes[0].userHash, /^[a-f0-9]{64}$/);
    assert.equal(writes[0].userHash, writes[1].userHash);
    assert.notEqual(writes[0].userHash, writes[2].userHash);
    assert.equal(writes[0].userId, 1);
    assert.notEqual(writes[0].userHash, writes[0].questionHash);
});
