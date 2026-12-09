const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chunkText, capContext, createLessonContextPipeline, MAX_CONTEXT_BYTES } = require("../../services/copilot/lessonContextPipeline");

function fixture() {
    const lesson = {
        title: "Functions",
        description: "Introduction",
        content: "Instructor notes",
        transcript: "Video transcript",
        updatedAt: new Date("2026-11-01T00:00:00Z"),
        module: {
            title: "JavaScript",
            course: { title: "Programming" },
            assessments: [{ questions: [{ questionText: "What is a closure?", answer: "private-answer" }] }],
        },
    };
    const entries = new Map();
    const reads = [];
    const writes = [];
    const errors = [];
    const prisma = { lesson: { findUnique: async (query) => {
        reads.push(query);
        return lesson;
    } } };
    const cache = {
        get: async (key) => entries.get(key) ?? null,
        set: async (key, value, ttl) => {
            writes.push({ key, value, ttl });
            entries.set(key, value);
        },
    };
    const options = { prisma, cache, ttlMs: 10000, onError: (...args) => errors.push(args) };
    return { lesson, entries, reads, writes, errors, options, pipeline: createLessonContextPipeline(options) };
}

test("chunks preserve text and each chunk is strictly below 4000 bytes", () => {
    const original = "hello ".repeat(2500);
    const chunks = chunkText(original);
    assert.equal(chunks.join(""), original);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => Buffer.byteLength(chunk) < 4000));
});

test("chunk boundaries preserve multi-byte characters", () => {
    const original = "A".repeat(3998) + "🙂漢é".repeat(700);
    const chunks = chunkText(original);
    assert.equal(chunks[0].length, 3998);
    assert.equal(chunks.join(""), original);
    assert.ok(chunks.every((chunk) => chunk === Buffer.from(chunk).toString("utf8")));
});

test("empty text yields no chunks", () => assert.deepEqual(chunkText(""), []));

test("cold fallback text also fits its byte budget", () => {
    const value = capContext("नमस्ते ".repeat(1500));
    assert.ok(Buffer.byteLength(value) <= MAX_CONTEXT_BYTES);
    assert.match(value, /\[\.\.\.truncated\]$/);
    assert.equal(capContext("Short lesson"), "Short lesson");
});

test("returns immediately on a cold lookup and starts DB extraction on a background tick", async () => {
    const { pipeline, lesson, reads } = fixture();
    const job = pipeline.schedule(10);
    assert.equal(reads.length, 0);
    assert.equal(await pipeline.read(10, lesson.updatedAt), null);
    await job;
    assert.equal(reads.length, 1);
});

test("extracts lesson notes, transcript and question text without answer material", async () => {
    const { pipeline, lesson, reads } = fixture();
    await pipeline.schedule(10);
    const result = await pipeline.read(10, lesson.updatedAt);
    assert.match(result, /Instructor notes/);
    assert.match(result, /Video transcript/);
    assert.match(result, /What is a closure\?/);
    assert.doesNotMatch(result, /private-answer/);
    assert.equal(reads[0].select.module.select.assessments.where.status, "ACTIVE");
    assert.deepEqual(reads[0].select.module.select.assessments.select.questions.select, { questionText: true });
});

test("long notes and transcript leave room for assessment questions", async () => {
    const { pipeline, lesson, writes } = fixture();
    lesson.content = "Notes ".repeat(4000);
    lesson.transcript = "Transcript ".repeat(4000);
    await pipeline.schedule(10);
    assert.ok(writes[0].value.sections.flat().every((chunk) => Buffer.byteLength(chunk) <= MAX_CONTEXT_BYTES));
    const result = await pipeline.read(10, lesson.updatedAt);
    assert.ok(Buffer.byteLength(result) <= MAX_CONTEXT_BYTES);
    assert.match(result, /Lesson notes/);
    assert.match(result, /Lesson transcript/);
    assert.match(result, /Assessment questions/);
});

test("cache entries are shared via Redis-compatible storage and scoped to the lesson version", async () => {
    const { pipeline, lesson, options, writes } = fixture();
    await pipeline.schedule(10);
    assert.equal(writes[0].key, "copilot:lesson-context:v2:10:" + lesson.updatedAt.getTime());
    assert.equal(writes[0].ttl, 10000);
    const otherInstance = createLessonContextPipeline(options);
    assert.match(await otherInstance.read(10, lesson.updatedAt), /Video transcript/);
    assert.equal(await otherInstance.read(11, lesson.updatedAt), null);
});

test("updated lesson never reads the previous version and is rebuilt with the new content", async () => {
    const { pipeline, lesson, writes } = fixture();
    await pipeline.schedule(10);
    lesson.updatedAt = new Date("2026-11-02T00:00:00Z");
    lesson.transcript = "Revised transcript";
    pipeline.invalidate(10);
    assert.equal(await pipeline.read(10, lesson.updatedAt), null);
    await pipeline.schedule(10);
    assert.match(await pipeline.read(10, lesson.updatedAt), /Revised transcript/);
    assert.notEqual(writes[0].key, writes[1].key);
});

test("multiple requests for the same pending lesson share one extraction", async () => {
    const { pipeline, reads } = fixture();
    await Promise.all([pipeline.schedule(10), pipeline.schedule(10), pipeline.schedule(10)]);
    assert.equal(reads.length, 1);
});

test("missing lessons do not write context", async () => {
    const { pipeline, options, writes } = fixture();
    options.prisma.lesson.findUnique = async () => null;
    await pipeline.schedule(10);
    assert.equal(writes.length, 0);
});

test("Redis failures preserve prepared local context", async () => {
    const { pipeline, lesson, options, errors } = fixture();
    options.cache.get = async () => { throw new Error("Redis unavailable"); };
    options.cache.set = options.cache.get;
    assert.equal(await pipeline.read(10, lesson.updatedAt), null);
    await pipeline.schedule(10);
    assert.match(await pipeline.read(10, lesson.updatedAt), /Instructor notes/);
    assert.equal(errors.length, 1);
});

test("summary transcript uses its own budget and reports truncated excerpts", async () => {
    const { pipeline, lesson } = fixture();
    lesson.content = "Distracting notes ".repeat(1000);
    lesson.transcript = "Video words ".repeat(1000);
    await pipeline.prepare(10);
    const details = await pipeline.readDetails(10, lesson.updatedAt);
    assert.match(details.transcript, /^Video words/);
    assert.doesNotMatch(details.transcript, /Distracting notes/);
    assert.equal(details.transcriptTruncated, true);
    assert.ok(Buffer.byteLength(details.transcript) <= MAX_CONTEXT_BYTES);
});

test("empty transcript does not turn lesson notes into video evidence", async () => {
    const { pipeline, lesson } = fixture();
    lesson.transcript = "   ";
    const details = await pipeline.prepare(10);
    assert.equal(details.transcript, "");
    assert.equal(details.transcriptTruncated, false);
});
