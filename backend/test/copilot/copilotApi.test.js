/*
 * TC-014: integration tests for the copilot HTTP API (TC-003).
 * Covers streaming format, RBAC, rate limiting, context extraction + cache
 * hit/miss, hint safety, generate, provider error mapping and secrets.
 *
 *   node --test test/copilot/
 */
const h = require("./harness");
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const copilotRoutes = require("../../routes/copilotRoutes");
const permissionService = require("../../services/permissionService");
const contextService = require("../../services/copilot/contextService");
const { limiters } = require("../../services/copilot/rateLimiter");
const secrets = require("../../config/secrets");
const { sanitizeHint } = require("../../services/copilot/copilotService");

let fakeServer;
let base;
let apiServer;

test.before(async () => {
    fakeServer = await h.startFakeOpenAI();
    const app = express();
    app.use(express.json());
    app.use("/api/copilot", copilotRoutes);
    app.use((err, req, res, next) => res.status(err.status || 500).json({ success: false, code: err.code, message: err.message }));
    apiServer = http.createServer(app);
    await new Promise((r) => apiServer.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${apiServer.address().port}`;
});

test.after(() => {
    apiServer.close();
    fakeServer.close();
});

test.beforeEach(() => {
    h.resetFake();
    permissionService.resetForTests();
    contextService.resetForTests();
    Object.values(limiters).forEach((l) => l.reset());
    secrets.setSecretFetcherForTests(null);
    delete process.env.COPILOT_SECRET_ID;
    process.env.OPENAI_API_KEY = "sk-test-not-a-real-key-copilot";
});

const post = (path, body, { user, headers = {} } = {}) =>
    fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(user ? h.auth(user) : {}), ...headers },
        body: JSON.stringify(body),
    });

const chat = (body, opts) => post("/api/copilot/chat", { contextType: "general", question: "What is a closure?", ...body }, opts);

test('lesson chat validates playback position and includes it in provider context', async () => {
    const result = await chat({ contextType: 'lesson', lessonId: 10, videoTimestampSeconds: 83, stream: false }, { user: 2, headers: { Accept: 'application/json' } });
    assert.equal(result.status, 200);
    assert.ok(h.fake.requests[0].body.messages.some((message) => message.content.includes('Playback position when asked: 83 seconds')));
    const invalid = await chat({ videoTimestampSeconds: -1 }, { user: 2 });
    assert.equal(invalid.status, 400);
    const missingLesson = await chat({ videoTimestampSeconds: 12 }, { user: 2 });
    assert.equal(missingLesson.status, 400);
});

// ---------------------------------------------------------------- streaming
test("chat streams SSE: meta, ordered tokens, done with token count and latency", async () => {
    const res = await chat({}, { user: 2 });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/event-stream/);
    assert.ok(res.headers.get("x-request-id"));
    assert.match(res.headers.get("trailer"), /X-Token-Count/);

    const events = h.parseSse(await res.text());
    assert.equal(events[0].event, "meta");
    assert.equal(events[0].data.contextType, "general");
    assert.ok(events[0].data.sessionId);

    const tokens = events.filter((e) => e.event === "token");
    assert.deepEqual(tokens.map((t) => t.data.token), ["Hel", "lo", " world"]);
    assert.deepEqual(tokens.map((t) => t.data.index), [0, 1, 2]);

    const done = events.at(-1);
    assert.equal(done.event, "done");
    assert.equal(done.data.tokenCount, 3);
    assert.equal(done.data.promptTokens, 42);
    assert.equal(typeof done.data.latencyMs, "number");
    assert.equal(typeof done.data.firstTokenLatencyMs, "number");
});

test("chat sends the key server-side only and never echoes it", async () => {
    const res = await chat({}, { user: 2 });
    const text = await res.text();
    assert.ok(!text.includes("sk-test-not-a-real-key-copilot"));
    assert.equal(h.fake.requests[0].auth, "Bearer sk-test-not-a-real-key-copilot");
    assert.equal(h.fake.requests[0].body.stream, true);
    assert.equal(h.fake.requests[0].body.model, "gpt-4o-mini");
});

test("server-selected models stay isolated across concurrent provider calls", async () => {
    const { streamChat } = require('../../services/copilot/llmClient');
    const run = async (modelOverride) => {
        const events = [];
        for await (const event of streamChat({ messages: [{ role: 'user', content: 'Test' }], modelOverride })) events.push(event);
        return events;
    };
    await Promise.all([run('model-first'), run('model-second')]);
    assert.deepEqual(h.fake.requests.map(request => request.body.model).sort(), ['model-first', 'model-second']);
    await assert.rejects(run('  '), /Invalid model override/);
    assert.equal(h.fake.requests.length, 2);
});

test("chat, hint, and draft services forward their server-selected models", async () => {
    const service = require('../../services/copilot/copilotService');
    const [chatResult, hintResult, draftResult] = await Promise.all([
        service.streamAnswer({ user: h.users[1], input: { contextType: 'general', question: 'Test' }, modelOverride: 'chat-model' }),
        service.generateHint({ codeSnippet: 'x', language: 'python', modelOverride: 'hint-model' }),
        service.generateDraft({ topic: 'Testing', contentType: 'outline', modelOverride: 'draft-model' }),
    ]);
    assert.equal(chatResult.answer, 'Hello world');
    assert.ok(hintResult.hint);
    assert.equal(hintResult.promptTokens, 42);
    assert.equal(hintResult.completionTokens, 3);
    assert.equal(draftResult.metadata.model, 'draft-model');
    assert.deepEqual(h.fake.requests.map(request => request.body.model).sort(), ['chat-model', 'draft-model', 'hint-model']);
});

test("chat JSON mode returns X-Token-Count and X-Latency-Ms headers", async () => {
    const res = await chat({ stream: false, sessionId: "s-json" }, { user: 2 });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-token-count"), "3");
    assert.match(res.headers.get("x-latency-ms"), /^\d+$/);
    const body = await res.json();
    assert.equal(body.data.answer, "Hello world");
    assert.equal(body.data.sessionId, "s-json");
});

test("Accept: application/json selects JSON mode", async () => {
    const res = await chat({}, { user: 2, headers: { Accept: "application/json" } });
    assert.match(res.headers.get("content-type"), /application\/json/);
    assert.equal((await res.json()).data.answer, "Hello world");
});

test("token count falls back to streamed chunks when the provider sends no usage", async () => {
    h.fake.usage = null;
    const events = h.parseSse(await (await chat({}, { user: 2 })).text());
    assert.equal(events.at(-1).data.tokenCount, 3);
    assert.equal(events.at(-1).data.promptTokens, null);
});

// ---------------------------------------------------------------- RBAC
test("RBAC: no token -> 401", async () => {
    assert.equal((await chat({})).status, 401);
});

test("RBAC: every standard role inherits copilot:access", async () => {
    for (const id of [1, 2, 4, 5]) {
        const res = await chat({ stream: false }, { user: id });
        assert.equal(res.status, 200, `user ${id}`);
    }
});

test("RBAC: role without copilot:access -> 403 PERMISSION_DENIED", async () => {
    const res = await chat({}, { user: 6 }); // Moderator: outside hierarchy, no grant
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "PERMISSION_DENIED");
    assert.equal(h.fake.requests.length, 0);
});

test("RBAC: denying Learner via override blocks learners but not TAs", async () => {
    permissionService.setOverride("Learner", "copilot:access", "deny", "Admin");
    assert.equal((await chat({ stream: false }, { user: 2 })).status, 403);
    assert.equal((await chat({ stream: false }, { user: 5 })).status, 200);
});

// ---------------------------------------------------------------- validation
test("validation: missing question / bad contextType / bad lessonId -> 400", async () => {
    let res = await post("/api/copilot/chat", { contextType: "general" }, { user: 2 });
    assert.equal(res.status, 400);
    res = await chat({ contextType: "nope" }, { user: 2 });
    assert.equal((await res.json()).code, "VALIDATION_ERROR");
    res = await chat({ lessonId: -1 }, { user: 2 });
    assert.equal(res.status, 400);
    res = await chat({ question: "x".repeat(2001) }, { user: 2 });
    assert.equal(res.status, 400);
});

// ---------------------------------------------------------------- rate limit
test("rate limit: 429 with Retry-After after the per-user limit", async () => {
    const limit = Number(process.env.COPILOT_CHAT_LIMIT);
    for (let i = 0; i < limit; i += 1) {
        const ok = await chat({ stream: false }, { user: 2 });
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get("ratelimit-remaining"), String(limit - i - 1));
    }
    const res = await chat({ stream: false }, { user: 2 });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) >= 1);
    assert.equal((await res.json()).code, "RATE_LIMITED");
    // other users are unaffected
    assert.equal((await chat({ stream: false }, { user: 5 })).status, 200);
});

test("rate limit: premium tier gets the higher limit (100/min in production)", async () => {
    const free = Number(process.env.COPILOT_CHAT_LIMIT);
    const premium = Number(process.env.COPILOT_CHAT_PREMIUM_LIMIT);
    assert.ok(premium > free);
    for (let i = 0; i < premium; i += 1) {
        const ok = await chat({ stream: false }, { user: 4 }); // Instructor: premium by default
        assert.equal(ok.status, 200, `request ${i + 1}`);
        assert.equal(ok.headers.get("x-copilot-tier"), "premium");
        assert.equal(ok.headers.get("ratelimit-limit"), String(premium));
    }
    assert.equal((await chat({ stream: false }, { user: 4 })).status, 429);
});

test("rate limit: tier comes from COPILOT_PREMIUM_EMAILS / COPILOT_PREMIUM_ROLES", async () => {
    const { tierOf } = require("../../services/copilot/rateLimiter");
    assert.equal(tierOf({ role: "Learner", email: "learner@test.local" }), "free");
    assert.equal(tierOf(null), "free");
    process.env.COPILOT_PREMIUM_EMAILS = "Learner@Test.local, vip@x.com";
    try {
        assert.equal(tierOf({ role: "Learner", email: "learner@test.local" }), "premium");
        const res = await chat({}, { user: 2 });
        assert.equal(h.parseSse(await res.text())[0].data.tier, "premium");
    } finally {
        delete process.env.COPILOT_PREMIUM_EMAILS;
    }
    process.env.COPILOT_PREMIUM_ROLES = "";
    try {
        assert.equal(tierOf({ role: "Admin" }), "free");
    } finally {
        delete process.env.COPILOT_PREMIUM_ROLES;
    }
});

test("rate limit: the window resets and counting starts again", async () => {
    const { RateLimiter } = require("../../services/copilot/rateLimiter");
    const limiter = new RateLimiter({ limit: 2, windowMs: 40 });
    assert.equal(limiter.hit("u").allowed, true);
    assert.equal(limiter.hit("u").allowed, true);
    const blocked = limiter.hit("u");
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 40);
    await h.sleep(55);
    assert.deepEqual(limiter.hit("u"), { allowed: true, remaining: 1, retryAfterMs: 0, limit: 2 });
    limiter.sweep(Date.now() + 1000);
    assert.equal(limiter.buckets.size, 0);
});

test("validation: missing contextType and wrong types are rejected by Zod with the field name", async () => {
    let body = await (await post("/api/copilot/chat", { question: "hi" }, { user: 2 })).json();
    assert.equal(body.code, "VALIDATION_ERROR");
    assert.equal(body.field, "contextType");
    assert.match(body.message, /contextType must be one of: lesson, code, forum, dashboard, instructor, general/);
    body = await (await post("/api/copilot/chat", { question: 42, contextType: "general" }, { user: 2 })).json();
    assert.equal(body.field, "question");
    body = await (await chat({ sessionId: "bad id!" }, { user: 2 })).json();
    assert.equal(body.field, "sessionId");
    assert.equal(h.fake.requests.length, 0);
});

test("streaming: concurrent requests are isolated (own session, own tokens)", async () => {
    h.fake.delayMs = 5;
    const users = [1, 2, 4, 5];
    const results = await Promise.all(users.map((id, i) => chat({ sessionId: `iso-${i}` }, { user: id }).then((r) => r.text())));
    results.forEach((text, i) => {
        const events = h.parseSse(text);
        assert.equal(events[0].data.sessionId, `iso-${i}`);
        assert.equal(events.at(-1).data.sessionId, `iso-${i}`);
        assert.deepEqual(events.filter((e) => e.event === "token").map((e) => e.data.token), ["Hel", "lo", " world"]);
    });
    assert.equal(h.fake.requests.length, users.length);
});

test("streaming: token count matches the provider usage and latency covers the stream", async () => {
    h.fake.tokens = Array.from({ length: 12 }, (_, i) => `t${i} `);
    h.fake.usage = { prompt_tokens: 50, completion_tokens: 12 };
    h.fake.delayMs = 10;
    const res = await chat({ stream: false }, { user: 2 });
    const { data } = await res.json();
    assert.equal(data.tokenCount, 12);
    assert.equal(data.streamedChunks, 12);
    assert.equal(res.headers.get("x-token-count"), "12");
    assert.ok(Number(res.headers.get("x-latency-ms")) >= 100, "latency includes the 12 x 10 ms stream");
    assert.ok(data.firstTokenLatencyMs <= data.latencyMs);
});

test("mock LLM: COPILOT_PROVIDER=mock streams SSE tokens without a key or network", async () => {
    process.env.COPILOT_PROVIDER = "mock";
    process.env.COPILOT_MOCK_TOKEN_MS = "0";
    delete process.env.OPENAI_API_KEY;
    try {
        const res = await chat({ question: "What is a closure?" }, { user: 2 });
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-type"), /text\/event-stream/);
        const events = h.parseSse(await res.text());
        const tokens = events.filter((e) => e.event === "token");
        assert.ok(tokens.length > 5);
        assert.match(tokens.map((t) => t.data.token).join(""), /What is a closure\?/);
        assert.equal(events.at(-1).data.tokenCount, tokens.length);
        assert.equal(h.fake.requests.length, 0, "no provider call");

        const draft = await (await post("/api/copilot/generate", { topic: "Closures", contentType: "mcq" }, { user: 4 })).json();
        assert.equal(draft.data.structured, true);
        assert.equal(draft.data.metadata.model, "thinkz-mock-llm-v1");
        const hint = await (await post("/api/copilot/hint", { codeSnippet: "x", language: "python", sessionId: "mock" }, { user: 2 })).json();
        assert.match(hint.data.hint, /loop/);
    } finally {
        delete process.env.COPILOT_PROVIDER;
        delete process.env.COPILOT_MOCK_TOKEN_MS;
    }
});

test("mock LLM: every content type has a valid structured draft and aborts stop the stream", async () => {
    const mock = require("../../services/copilot/mockLlm");
    const { parseDraft } = require("../../services/copilot/copilotService");
    for (const type of ["mcq", "prompt", "outline"]) {
        const text = mock.answerFor([{ role: "system", content: `"contentType": "${type}"` }, { role: "user", content: "Topic: Loops" }]);
        assert.ok(parseDraft(text, type), type);
        assert.match(text, /Loops/);
    }
    const controller = new AbortController();
    controller.abort();
    const seen = [];
    for await (const e of mock.mockStream({ messages: [{ role: "user", content: "hi" }], signal: controller.signal })) seen.push(e);
    assert.deepEqual(seen.filter((e) => e.type === "token"), []);
});

// ---------------------------------------------------------------- context
test("context: lesson content is sent to the model for an enrolled learner", async () => {
    const res = await chat({ contextType: "lesson", lessonId: 10, stream: false }, { user: 2 });
    assert.equal(res.status, 200);
    const messages = h.fake.requests[0].body.messages;
    const context = messages.find((m) => m.role === "system" && m.content.includes("Context for this question"));
    assert.match(context.content, /A closure captures variables/);
    assert.match(context.content, /Course: JavaScript Basics/);
    assert.equal(messages.at(-1).role, "user");
});

test("context: learner not enrolled -> 403 NOT_ENROLLED (plain JSON, no stream)", async () => {
    const res = await chat({ contextType: "lesson", lessonId: 10 }, { user: 3 });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "NOT_ENROLLED");
    assert.equal(h.fake.requests.length, 0);
});

test("context: staff may use any lesson; unknown lesson -> 404", async () => {
    assert.equal((await chat({ lessonId: 10, stream: false }, { user: 5 })).status, 200);
    const res = await chat({ lessonId: 999 }, { user: 1 });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, "LESSON_NOT_FOUND");
});

test("context: payload is capped below ~4000 tokens", async () => {
    await chat({ lessonId: 11, stream: false }, { user: 1 });
    const context = h.fake.requests[0].body.messages.find((m) => m.content.includes("Context for this question"));
    assert.ok(context.content.length < contextService.MAX_CONTEXT_CHARS + 500);
    assert.match(context.content, /\[\.\.\.truncated\]/);
});

test("context cache: miss then hit; updatedAt change and invalidateLesson force a reload", async () => {
    const before = h.dbCalls.lessonFull;
    await chat({ lessonId: 10, stream: false }, { user: 1 });
    await chat({ lessonId: 10, stream: false }, { user: 1 });
    assert.deepEqual(
        { hits: contextService.getCacheStats().hits, misses: contextService.getCacheStats().misses },
        { hits: 1, misses: 1 }
    );
    assert.equal(h.dbCalls.lessonFull - before, 1);

    h.lessons[10].updatedAt = new Date("2026-11-20T00:00:00Z"); // lesson edited
    await chat({ lessonId: 10, stream: false }, { user: 1 });
    assert.equal(contextService.getCacheStats().misses, 2);

    contextService.invalidateLesson(10);
    await chat({ lessonId: 10, stream: false }, { user: 1 });
    assert.equal(contextService.getCacheStats().misses, 3);
});

test("context provider is pluggable (TC-006 pipeline hook)", async () => {
    contextService.setContextProvider(async ({ lessonId }) => `PIPELINE CONTEXT ${lessonId}`);
    await chat({ lessonId: 10, stream: false }, { user: 2 });
    assert.ok(h.fake.requests[0].body.messages.some((m) => m.content.includes("PIPELINE CONTEXT 10")));
});

// ---------------------------------------------------------------- hint
test("hint: long code from the model is removed (never a full solution)", async () => {
    h.fake.tokens = ["Check your loop bounds.\n", "```python\n", "def solve(n):\n    total = 0\n    for i in range(n):\n        total += i\n    return total\n", "```"];
    const res = await post("/api/copilot/hint", { codeSnippet: "def solve(n): pass", language: "python", sessionId: "c-1" }, { user: 2 });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.redacted, true);
    assert.ok(!data.hint.includes("def solve"));
    assert.match(data.hint, /Check your loop bounds/);
    assert.match(data.hint, /never include a full solution/);
});

test("hint: system prompt forbids full solutions and includes code + error", async () => {
    await post("/api/copilot/hint", { codeSnippet: "print(x)", errorOutput: "NameError: x", questionContext: "Print x", language: "python", sessionId: "c-2" }, { user: 2 });
    const [system, user] = h.fake.requests[0].body.messages;
    assert.match(system.content, /NEVER write the full or corrected solution/);
    assert.match(user.content, /print\(x\)/);
    assert.match(user.content, /NameError: x/);
    assert.match(user.content, /Exercise:\nPrint x/);
});

test("hint: 5-per-session cap with hintsRemaining counter; other sessions unaffected", async () => {
    const limit = Number(process.env.COPILOT_HINT_LIMIT);
    for (let i = 0; i < limit; i += 1) {
        const res = await post("/api/copilot/hint", { codeSnippet: "x", language: "js", sessionId: "s-a" }, { user: 2 });
        assert.equal(res.status, 200);
        const { data } = await res.json();
        assert.equal(data.hintsUsed, i + 1);
        assert.equal(data.hintsRemaining, limit - i - 1);
        assert.equal(res.headers.get("x-hints-remaining"), String(limit - i - 1));
    }
    assert.equal((await post("/api/copilot/hint", { codeSnippet: "x", language: "js", sessionId: "s-a" }, { user: 2 })).status, 429);
    assert.equal((await post("/api/copilot/hint", { codeSnippet: "x", language: "js", sessionId: "s-b" }, { user: 2 })).status, 200);
});

test("hint: without sessionId the session is the exercise, not the code", async () => {
    const limit = Number(process.env.COPILOT_HINT_LIMIT);
    for (let i = 0; i < limit; i += 1) {
        assert.equal((await post("/api/copilot/hint", { codeSnippet: `attempt ${i}`, language: "python", questionContext: "Sum a list" }, { user: 2 })).status, 200);
    }
    // Changing the code does not reset the limit for the same exercise...
    assert.equal((await post("/api/copilot/hint", { codeSnippet: "new attempt", language: "python", questionContext: "Sum a list" }, { user: 2 })).status, 429);
    // ...a different exercise has its own 5 hints.
    assert.equal((await post("/api/copilot/hint", { codeSnippet: "x", language: "python", questionContext: "Reverse a string" }, { user: 2 })).status, 200);
});

test("hint: codeSnippet and a supported language are required", async () => {
    assert.equal((await post("/api/copilot/hint", { language: "python" }, { user: 2 })).status, 400);
    assert.equal((await post("/api/copilot/hint", { codeSnippet: "x" }, { user: 2 })).status, 400);
    const bad = await post("/api/copilot/hint", { codeSnippet: "x", language: "ruby" }, { user: 2 });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { success: false, code: "VALIDATION_ERROR", message: "language must be one of: python, javascript, java, cpp", field: "language" });
});

test("hint: Python, JavaScript, Java and C++ (with aliases) are supported", async () => {
    for (const [language, expected] of [["python", "python"], ["JS", "javascript"], ["java", "java"], ["c++", "cpp"], ["cpp", "cpp"]]) {
        const res = await post("/api/copilot/hint", { codeSnippet: "x", language, sessionId: `lang-${expected}-${language.length}` }, { user: 2 });
        assert.equal(res.status, 200, language);
        assert.equal((await res.json()).data.language, expected);
    }
});

test("hint: unfenced full solutions in any language are removed (guidance only)", async () => {
    const solutions = {
        python: "Here you go:\ndef total(nums):\n    s = 0\n    for n in nums:\n        s += n\n    return s",
        javascript: "Try:\nfunction total(nums) {\n  let s = 0;\n  for (const n of nums) s += n;\n  return s;\n}",
        java: "public static int total(int[] nums) {\n    int s = 0;\n    for (int n : nums) s += n;\n    return s;\n}",
        cpp: "#include <vector>\nint main() {\n  std::vector<int> v{1,2};\n  return 0;\n}",
    };
    for (const [language, text] of Object.entries(solutions)) {
        h.resetFake();
        h.fake.tokens = [text];
        const res = await post("/api/copilot/hint", { codeSnippet: "x", language, sessionId: `sol-${language}` }, { user: 2 });
        const { data } = await res.json();
        assert.equal(data.redacted, true, language);
        assert.equal(data.guidanceOnly, true);
        assert.match(data.hint, /never include a full solution/, language);
        assert.ok(!/return s|return 0/.test(data.hint), `${language} solution body removed`);
    }
});

test("hint: every hint is logged with ai_assisted metadata, never the code", async () => {
    const aiAssistLog = require("../../services/copilot/aiAssistLog");
    aiAssistLog.resetForTests();
    const res = await post("/api/copilot/hint", { codeSnippet: "secret_code_here()", language: "java", sessionId: "log-1" }, { user: 2 });
    assert.equal((await res.json()).data.ai_assisted, true);
    const [entry] = aiAssistLog.recent();
    assert.equal(entry.ai_assisted, true);
    assert.equal(entry.feature, "playground_hint");
    assert.equal(entry.userId, 2);
    assert.equal(entry.sessionId, "log-1");
    assert.equal(entry.language, "java");
    assert.equal(typeof entry.latencyMs, "number");
    assert.ok(!JSON.stringify(entry).includes("secret_code_here"));
});

test("sanitizeHint keeps short inline snippets", () => {
    assert.deepEqual(sanitizeHint("Try `i <= n`.\n```js\nfor (;;) {}\n```"), { hint: "Try `i <= n`.\n```js\nfor (;;) {}\n```", redacted: false });
    assert.equal(sanitizeHint("```\n" + "a\n".repeat(10)).redacted, true); // unterminated block
});

// ---------------------------------------------------------------- generate
const MCQ = { title: "REST", questions: [{ question: "Which verb creates?", options: ["GET", "POST", "PUT", "HEAD"], answerIndex: 1, explanation: "POST creates." }] };

test("generate: MCQ draft is returned structured, with model, token usage and latency metadata", async () => {
    h.fake.tokens = ["```json\n", JSON.stringify(MCQ), "\n```"];
    h.fake.usage = { prompt_tokens: 120, completion_tokens: 40 };
    const res = await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq", additionalContext: "First-year students" }, { user: 4 });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.aiDrafted, true);
    assert.equal(data.structured, true);
    assert.equal(data.contentType, "mcq");
    assert.deepEqual(data.draft, MCQ);
    assert.equal(data.metadata.model, "gpt-4o-mini");
    assert.deepEqual(data.metadata.tokenUsage, { promptTokens: 120, completionTokens: 40, totalTokens: 160 });
    assert.equal(typeof data.metadata.latencyMs, "number");
    assert.equal(res.headers.get("x-token-count"), "40");
    const [system, user] = h.fake.requests[0].body.messages;
    assert.match(system.content, /"contentType": "mcq"/);
    assert.match(system.content, /JSON only/);
    assert.match(user.content, /Additional context:\nFirst-year students/);
});

test("generate: prompt and outline drafts are validated against their structure", async () => {
    const shapes = {
        prompt: { title: "T", prompt: "Explain REST.", expectedPoints: ["verbs"], rubric: [{ criterion: "Accuracy", points: 5 }] },
        outline: { title: "T", sections: [{ heading: "Intro", points: ["What REST is"] }] },
    };
    for (const [contentType, draft] of Object.entries(shapes)) {
        h.resetFake();
        h.fake.tokens = [JSON.stringify(draft)];
        const { data } = await (await post("/api/copilot/generate", { topic: "REST APIs", contentType }, { user: 1 })).json();
        assert.equal(data.structured, true, contentType);
        assert.deepEqual(data.draft, draft);
    }
});

test("generate: invalid model output is kept as raw text, not lost", async () => {
    h.fake.tokens = ["Sorry, here are some ideas: ..."];
    const { data } = await (await post("/api/copilot/generate", { topic: "REST APIs", contentType: "outline" }, { user: 4 })).json();
    assert.equal(data.structured, false);
    assert.equal(data.draft, null);
    assert.equal(data.raw, "Sorry, here are some ideas: ...");
    h.fake.tokens = ['{"title": "x", "questions": [{"question": "q", "options": ["a"], "answerIndex": 9}]}'];
    assert.equal((await (await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq" }, { user: 4 })).json()).data.structured, false);
});

test("generate: invalid contentType -> 400 listing the allowed types", async () => {
    const res = await post("/api/copilot/generate", { topic: "REST APIs", contentType: "poem" }, { user: 4 });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), {
        success: false,
        code: "VALIDATION_ERROR",
        message: "contentType must be one of: mcq, prompt, outline",
        field: "contentType",
        allowedTypes: ["mcq", "prompt", "outline"],
    });
    const short = await (await post("/api/copilot/generate", { topic: "x", contentType: "mcq" }, { user: 4 })).json();
    assert.equal(short.field, "topic");
    assert.equal(short.allowedTypes, undefined);
});

test("generate: RBAC - learners and TAs are forbidden, no token is 401", async () => {
    assert.equal((await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq" }, { user: 2 })).status, 403);
    assert.equal((await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq" }, { user: 5 })).status, 403);
    assert.equal((await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq" })).status, 401);
});

test("generate: rate limited per user (10/min in production)", async () => {
    const limit = Number(process.env.COPILOT_GENERATE_LIMIT);
    h.fake.tokens = [JSON.stringify(MCQ)];
    for (let i = 0; i < limit; i += 1) {
        assert.equal((await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq" }, { user: 4 })).status, 200);
    }
    const blocked = await post("/api/copilot/generate", { topic: "REST APIs", contentType: "mcq" }, { user: 4 });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
});

// ---------------------------------------------------------------- provider errors
for (const [providerStatus, status, code] of [
    [401, 502, "COPILOT_PROVIDER_AUTH"],
    [429, 503, "COPILOT_PROVIDER_BUSY"],
    [500, 502, "COPILOT_PROVIDER_ERROR"],
]) {
    test(`provider HTTP ${providerStatus} -> ${status} ${code} without leaking details`, async () => {
        h.fake.mode = `status:${providerStatus}`;
        const original = console.error;
        console.error = () => {};
        try {
            const res = await chat({}, { user: 2 });
            const raw = await res.text();
            assert.equal(res.status, status);
            assert.equal(JSON.parse(raw).code, code);
            assert.ok(!raw.includes("sk-test") && !raw.includes("Incorrect API key"));
        } finally {
            console.error = original;
        }
    });
}

test("not configured -> 503 COPILOT_NOT_CONFIGURED", async () => {
    delete process.env.OPENAI_API_KEY;
    const res = await chat({}, { user: 2 });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "COPILOT_NOT_CONFIGURED");
});

test("provider stream dropping mid-answer -> SSE error event", async () => {
    h.fake.mode = "midstream-error";
    const events = h.parseSse(await (await chat({}, { user: 2 })).text());
    assert.equal(events.find((e) => e.event === "token").data.token, "Hel");
    assert.equal(events.at(-1).event, "error");
    assert.equal(events.at(-1).data.code, "COPILOT_PROVIDER_ERROR");
});

test("unreachable provider -> 502 COPILOT_PROVIDER_UNREACHABLE", async () => {
    const saved = process.env.OPENAI_BASE_URL;
    process.env.OPENAI_BASE_URL = "http://127.0.0.1:1/v1";
    const original = console.error;
    console.error = () => {};
    try {
        const res = await chat({ stream: false }, { user: 2 });
        assert.equal(res.status, 502);
        assert.equal((await res.json()).code, "COPILOT_PROVIDER_UNREACHABLE");
    } finally {
        console.error = original;
        process.env.OPENAI_BASE_URL = saved;
    }
});

// ---------------------------------------------------------------- secrets (TC-002 consumer)
test("secrets: key is read from Secrets Manager (JSON secret) and cached", async () => {
    delete process.env.OPENAI_API_KEY;
    process.env.COPILOT_SECRET_ID = "thinkz/copilot";
    let calls = 0;
    secrets.setSecretFetcherForTests(async (id) => {
        calls += 1;
        assert.equal(id, "thinkz/copilot");
        return JSON.stringify({ OPENAI_API_KEY: "sk-from-secrets-manager" });
    });
    await chat({ stream: false }, { user: 2 });
    await chat({ stream: false }, { user: 2 });
    assert.equal(h.fake.requests[0].auth, "Bearer sk-from-secrets-manager");
    assert.equal(calls, 1);
});

test("secrets: plain-string secret is used as the key", async () => {
    process.env.COPILOT_SECRET_ID = "thinkz/copilot-plain";
    secrets.setSecretFetcherForTests(async () => "sk-plain-secret");
    await chat({ stream: false }, { user: 2 });
    assert.equal(h.fake.requests[0].auth, "Bearer sk-plain-secret");
});

test("secrets: Secrets Manager failure -> 502, missing SDK -> 503", async () => {
    const original = console.error;
    console.error = () => {};
    try {
        process.env.COPILOT_SECRET_ID = "thinkz/copilot";
        secrets.setSecretFetcherForTests(async () => { throw new Error("AccessDenied"); });
        let res = await chat({ stream: false }, { user: 2 });
        assert.equal(res.status, 502);
        assert.equal((await res.json()).code, "COPILOT_SECRET_UNAVAILABLE");

        secrets.setSecretFetcherForTests(async () => { throw new secrets.SecretConfigError("SDK not installed"); });
        res = await chat({ stream: false }, { user: 2 });
        assert.equal(res.status, 503);

        // Also exercise real defaultFetchSecretString (returns 503 if SDK missing, 502 if SDK installed without AWS creds)
        secrets.setSecretFetcherForTests(null);
        res = await chat({ stream: false }, { user: 2 });
        assert.ok([502, 503].includes(res.status));
    } finally {
        console.error = original;
    }
});

test("staging mock key: a Secrets Manager key starting with \"mock-\" streams canned tokens and honours aborts", async () => {
    const { streamChat } = require("../../services/copilot/llmClient");
    const saved = { key: process.env.OPENAI_API_KEY, provider: process.env.COPILOT_PROVIDER };
    process.env.OPENAI_API_KEY = "mock-staging-placeholder";
    delete process.env.COPILOT_PROVIDER;
    try {
        const messages = [{ role: "system", content: "rules" }, { role: "user", content: "What is recursion?" }];
        const events = [];
        for await (const event of streamChat({ messages })) events.push(event);
        const tokens = events.filter((e) => e.type === "token");
        assert.ok(tokens.length > 0);
        assert.match(tokens.map((t) => t.text).join(""), /What is recursion\?/);
        const usage = events.at(-1);
        assert.equal(usage.type, "usage");
        assert.ok(usage.promptTokens > 0);
        assert.equal(usage.completionTokens, tokens.length);

        const controller = new AbortController();
        controller.abort();
        await assert.rejects(async () => {
            for await (const _ of streamChat({ messages, signal: controller.signal })) { /* drain */ }
        }, (err) => err.status === 499 && err.code === "CLIENT_CLOSED");
    } finally {
        process.env.OPENAI_API_KEY = saved.key;
        if (saved.provider === undefined) delete process.env.COPILOT_PROVIDER;
        else process.env.COPILOT_PROVIDER = saved.provider;
    }
});
