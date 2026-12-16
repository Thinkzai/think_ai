/*
 * TC-014: integration tests for the copilot Socket.IO namespace (TC-004).
 * Covers auth/RBAC on connect, copilot:stream payload format, reconnection
 * replay of missed tokens, ownership, validation, shared rate limit and errors.
 */
const h = require("./harness");
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");

const initCopilotSocket = require("../../sockets/copilotSocket");
const permissionService = require("../../services/permissionService");
const sessionStore = require("../../services/copilot/sessionStore");
const { limiters } = require("../../services/copilot/rateLimiter");

let fakeServer;
let httpServer;
let url;
let copilotNsp;
const clients = [];

test.before(async () => {
    fakeServer = await h.startFakeOpenAI();
    httpServer = http.createServer();
    copilotNsp = initCopilotSocket(new Server(httpServer));
    await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${httpServer.address().port}/copilot`;
});

test.after(() => {
    clients.forEach((c) => c.close());
    httpServer.close();
    fakeServer.close();
    // socket.io keeps the process alive otherwise
    setTimeout(() => process.exit(0), 50).unref();
});

test.beforeEach(() => {
    h.resetFake();
    permissionService.resetForTests();
    sessionStore.resetForTests();
    Object.values(limiters).forEach((l) => l.reset());
});

function client(userId) {
    const socket = connect(url, {
        auth: userId ? { token: h.tokenFor(userId) } : {},
        transports: ["websocket"],
        reconnection: false,
        forceNew: true,
    });
    clients.push(socket);
    return socket;
}

const connected = (socket) =>
    new Promise((resolve, reject) => {
        socket.once("connect", () => resolve(socket));
        socket.once("connect_error", reject);
    });

const connectError = (socket) => new Promise((resolve) => socket.once("connect_error", resolve));

/** Collects copilot:stream events until isComplete (or an error). */
function collect(socket, { until = (e) => e.isComplete } = {}) {
    const events = [];
    return new Promise((resolve) => {
        socket.on("copilot:stream", (e) => {
            events.push(e);
            if (until(e, events)) resolve(events);
        });
        socket.on("copilot:error", (e) => resolve([...events, { error: e }]));
    });
}

const ask = (socket, payload) => new Promise((resolve) => socket.emit("copilot:ask", payload, resolve));

// ---------------------------------------------------------------- connect auth
test("connect without a token is rejected with AUTH_REQUIRED", async () => {
    const err = await connectError(client(null));
    assert.equal(err.data.code, "AUTH_REQUIRED");
    assert.equal(err.data.status, 401);
});

test("connect with an invalid token is rejected", async () => {
    const socket = connect(url, { auth: { token: "garbage" }, transports: ["websocket"], reconnection: false, forceNew: true });
    clients.push(socket);
    assert.equal((await connectError(socket)).data.code, "AUTH_REQUIRED");
});

test("role without copilot:access is rejected with PERMISSION_DENIED", async () => {
    const err = await connectError(client(6));
    assert.equal(err.data.code, "PERMISSION_DENIED");
    assert.equal(err.data.status, 403);
});

// ---------------------------------------------------------------- streaming
test("feedback storage failure does not discard a completed socket answer", async () => {
    h.db.copilotResponseRecord = { create: async () => { throw new Error('database unavailable'); } };
    process.env.COPILOT_FEEDBACK_ENABLED = 'true';
    try {
        const socket = await connected(client(2));
        const done = collect(socket);
        await ask(socket, { question: 'Explain closures', contextType: 'general', sessionId: 'feedback-outage' });
        const events = await done; const final = events.at(-1);
        assert.equal(final.isComplete, true);
        assert.equal(final.responseId, undefined);
        assert.equal(events.filter(e => !e.isComplete).map(e => e.token).join(''), 'Hello world');
    } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; }
});

test("enabled socket feedback returns an owned response ID and replays it", async () => {
    const responses = new Map();
    h.db.copilotResponseRecord = { create: async ({ data }) => { responses.set(data.id, data); return { id: data.id }; } };
    process.env.COPILOT_FEEDBACK_ENABLED = 'true';
    try {
        const socket = await connected(client(2));
        const done = collect(socket);
        await ask(socket, { question: 'Explain closures', contextType: 'general', sessionId: 'feedback-socket' });
        const final = (await done).at(-1);
        assert.equal(responses.get(final.responseId).ownerId, 2);
        assert.equal(responses.get(final.responseId).feature, 'chat');
        assert.ok(Number.isSafeInteger(responses.get(final.responseId).latencyMs));
        const replay = collect(socket);
        socket.emit('copilot:resume', { sessionId: 'feedback-socket', lastSeq: 0 });
        assert.equal((await replay).at(-1).responseId, final.responseId);
    } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; }
});

test("copilot:ask streams copilot:stream {sessionId, token, isComplete} in order", async () => {
    const socket = await connected(client(2));
    const done = collect(socket);
    const ack = await ask(socket, { question: "What is a closure?", contextType: "general", sessionId: "sock-1" });
    assert.deepEqual(ack, { ok: true, sessionId: "sock-1" });

    const events = await done;
    const tokens = events.filter((e) => !e.isComplete);
    assert.deepEqual(tokens.map((e) => e.token), ["Hel", "lo", " world"]);
    assert.deepEqual(tokens.map((e) => e.seq), [1, 2, 3]);
    for (const e of tokens) {
        assert.deepEqual(Object.keys(e).sort(), ["isComplete", "latencyMs", "seq", "sessionId", "token"]);
        assert.equal(typeof e.latencyMs, "number");
        assert.equal(e.sessionId, "sock-1");
        assert.equal(e.isComplete, false);
    }
    const final = events.at(-1);
    assert.equal(final.isComplete, true);
    assert.equal(final.token, "");
    assert.equal(final.seq, 4);
    assert.equal(final.tokenCount, 3);
    assert.equal(typeof final.latencyMs, "number");
});

test("a sessionId is generated when the client does not send one", async () => {
    const socket = await connected(client(2));
    const done = collect(socket);
    const ack = await ask(socket, { question: "hi", contextType: "general" });
    assert.equal(ack.ok, true);
    assert.match(ack.sessionId, /^[0-9a-f-]{36}$/);
    assert.equal((await done).at(-1).sessionId, ack.sessionId);
});

test("lesson socket includes the current playback position in model context", async () => {
    const socket = await connected(client(2));
    const done = collect(socket);
    const ack = await ask(socket, { question: "Explain this part", contextType: "lesson", lessonId: 10, videoTimestamp: 43.9, sessionId: "lesson-position" });
    assert.equal(ack.ok, true);
    assert.equal((await done).at(-1).isComplete, true);
    const messages = h.fake.requests.at(-1).body.messages;
    assert.ok(messages.some((message) => message.content.includes("Playback position when asked: 43 seconds")));
});

test("lesson socket rejects an invalid playback position", async () => {
    const socket = await connected(client(2));
    const ack = await ask(socket, { question: "Explain", contextType: "lesson", lessonId: 10, videoTimestamp: -1 });
    assert.equal(ack.ok, false);
    assert.equal(ack.code, "VALIDATION_ERROR");
});

// ---------------------------------------------------------------- reconnection replay
test("reconnection replays missed tokens, then continues live, without duplicates", async () => {
    h.fake.tokens = ["A", "B", "C", "D", "E", "F"];
    h.fake.delayMs = 60;

    const first = await connected(client(2));
    const firstEvents = collect(first, { until: (e, all) => all.length === 2 });
    await ask(first, { question: "q", contextType: "general", sessionId: "replay-1" });
    const received = await firstEvents;
    assert.deepEqual(received.map((e) => e.seq), [1, 2]);
    first.disconnect(); // connection drops mid-answer

    await h.sleep(130); // tokens keep being generated while offline

    const second = await connected(client(2));
    const rest = collect(second);
    const ack = await new Promise((r) => second.emit("copilot:resume", { sessionId: "replay-1", lastSeq: 2 }, r));
    assert.equal(ack.ok, true);
    assert.ok(ack.replayed >= 1, "some tokens were generated while disconnected");

    const after = await rest;
    const tokens = after.filter((e) => !e.isComplete);
    assert.deepEqual(tokens.map((e) => e.seq), [3, 4, 5, 6]);
    assert.equal([...received, ...tokens].map((e) => e.token).join(""), "ABCDEF");
    assert.equal(after.at(-1).isComplete, true);
});

test("resume after completion replays the remainder and the completion event", async () => {
    const socket = await connected(client(2));
    const done = collect(socket);
    await ask(socket, { question: "q", contextType: "general", sessionId: "replay-2" });
    await done;

    const other = await connected(client(2));
    const replay = collect(other);
    const ack = await new Promise((r) => other.emit("copilot:resume", { sessionId: "replay-2", lastSeq: 1 }, r));
    assert.deepEqual({ ok: ack.ok, replayed: ack.replayed, complete: ack.complete }, { ok: true, replayed: 2, complete: true });
    const events = await replay;
    assert.deepEqual(events.map((e) => e.seq), [2, 3, 4]);
    assert.equal(events.at(-1).isComplete, true);
});

test("a user cannot resume another user's session", async () => {
    const owner = await connected(client(2));
    const done = collect(owner);
    await ask(owner, { question: "q", contextType: "general", sessionId: "private-1" });
    await done;

    const intruder = await connected(client(5));
    const ack = await new Promise((r) => intruder.emit("copilot:resume", { sessionId: "private-1", lastSeq: 0 }, r));
    assert.equal(ack.ok, false);
    assert.equal(ack.code, "SESSION_NOT_FOUND");
});

// ---------------------------------------------------------------- errors / limits
test("invalid payload -> copilot:error VALIDATION_ERROR", async () => {
    const socket = await connected(client(2));
    const ack = await ask(socket, { contextType: "general" });
    assert.equal(ack.ok, false);
    assert.equal(ack.code, "VALIDATION_ERROR");
    const resumeAck = await new Promise((r) => socket.emit("copilot:resume", {}, r));
    assert.equal(resumeAck.code, "VALIDATION_ERROR");
});

test("rate limit is shared with the HTTP API -> RATE_LIMITED", async () => {
    const limit = Number(process.env.COPILOT_CHAT_LIMIT);
    for (let i = 0; i < limit; i += 1) limiters.chat.hit("user:2"); // e.g. used up over HTTP
    const socket = await connected(client(2));
    const ack = await ask(socket, { question: "q", contextType: "general" });
    assert.equal(ack.code, "RATE_LIMITED");
});

test("a second question on a session that is still streaming -> SESSION_BUSY", async () => {
    h.fake.delayMs = 40;
    const socket = await connected(client(2));
    const done = collect(socket);
    await ask(socket, { question: "q1", contextType: "general", sessionId: "busy-1" });
    const second = await ask(socket, { question: "q2", contextType: "general", sessionId: "busy-1" });
    assert.equal(second.code, "SESSION_BUSY");
    await done;
});

test("permission revoked after connecting -> PERMISSION_DENIED on ask", async () => {
    const socket = await connected(client(2));
    permissionService.setOverride("Learner", "copilot:access", "deny", "Admin");
    const ack = await ask(socket, { question: "q", contextType: "general" });
    assert.equal(ack.code, "PERMISSION_DENIED");
});

test("session evicted mid-stream: tokens keep flowing live (seq null) without crashing", async () => {
    h.fake.tokens = ["A", "B", "C"];
    h.fake.delayMs = 40;
    const socket = await connected(client(2));
    const done = collect(socket);
    await ask(socket, { question: "q", contextType: "general", sessionId: "evict-1" });
    await h.sleep(60);
    sessionStore.resetForTests(); // simulate expiry / eviction
    const events = await done;
    assert.equal(events.filter((e) => !e.isComplete).map((e) => e.token).join(""), "ABC");
    assert.equal(events.at(-1).isComplete, true);
    assert.equal(events.at(-1).seq, null);
});

test("provider failure -> copilot:error with a safe code", async () => {
    h.fake.mode = "status:429";
    const original = console.error;
    console.error = () => {};
    try {
        const socket = await connected(client(2));
        const done = collect(socket);
        await ask(socket, { question: "q", contextType: "general", sessionId: "err-1" });
        const events = await done;
        assert.deepEqual(events.at(-1).error, { sessionId: "err-1", code: "COPILOT_PROVIDER_BUSY", message: "Copilot is busy. Please try again shortly." });
    } finally {
        console.error = original;
    }
});

// ---------------------------------------------------------------- J-06
test("payload schema: every copilot:stream event matches {sessionId, token, isComplete, latencyMs, seq}", async () => {
    h.fake.delayMs = 5;
    const socket = await connected(client(2));
    const done = collect(socket);
    await ask(socket, { question: "q", contextType: "general", sessionId: "schema-1" });
    const events = await done;
    let previous = -1;
    for (const e of events) {
        assert.equal(typeof e.sessionId, "string");
        assert.equal(typeof e.token, "string");
        assert.equal(typeof e.isComplete, "boolean");
        assert.equal(typeof e.latencyMs, "number");
        assert.ok(Number.isInteger(e.seq) && e.seq > 0);
        assert.ok(e.latencyMs >= previous, "latency never goes backwards");
        previous = e.latencyMs;
    }
    assert.deepEqual(events.map((e) => e.isComplete), [false, false, false, true]);
    assert.equal(events.filter((e) => e.isComplete).length, 1, "exactly one isComplete event");
});

test("buffer limit: only the last 50 tokens are kept; resume reports what was dropped", async () => {
    h.fake.tokens = Array.from({ length: 80 }, (_, i) => `${i},`);
    const socket = await connected(client(2));
    const done = collect(socket);
    await ask(socket, { question: "q", contextType: "general", sessionId: "buf-1" });
    await done;
    assert.equal(sessionStore.BUFFER_SIZE, 50);
    assert.equal(sessionStore.get("buf-1", 2).chunks.length, 50);

    const late = await connected(client(2));
    const replay = collect(late);
    const ack = await new Promise((r) => late.emit("copilot:resume", { sessionId: "buf-1", lastSeq: 0 }, r));
    assert.deepEqual({ replayed: ack.replayed, dropped: ack.dropped, complete: ack.complete }, { replayed: 50, dropped: 30, complete: true });
    const events = await replay;
    const tokens = events.filter((e) => !e.isComplete);
    assert.equal(tokens.length, 50);
    assert.equal(tokens[0].seq, 31);
    assert.equal(tokens[0].token, "30,");
    assert.ok(tokens.every((e) => e.replayed === true));
    assert.equal(events.at(-1).seq, 81);
});

test("throughput: 100 tokens are delivered in under one second (>= 100 tokens/sec)", async () => {
    h.fake.tokens = Array.from({ length: 100 }, (_, i) => `w${i} `);
    const socket = await connected(client(2));
    const done = collect(socket);
    const started = Date.now();
    await ask(socket, { question: "q", contextType: "general", sessionId: "rate-1" });
    const events = await done;
    const elapsed = Date.now() - started;
    assert.equal(events.filter((e) => !e.isComplete).length, 100);
    assert.ok(elapsed < 1000, `100 tokens took ${elapsed} ms`);
    assert.deepEqual(events.filter((e) => !e.isComplete).map((e) => e.seq), Array.from({ length: 100 }, (_, i) => i + 1));
});

test("session isolation: two users streaming at once only receive their own tokens", async () => {
    h.fake.delayMs = 10;
    const a = await connected(client(2));
    const b = await connected(client(5));
    const doneA = collect(a);
    const doneB = collect(b);
    await Promise.all([
        ask(a, { question: "qa", contextType: "general", sessionId: "iso-a" }),
        ask(b, { question: "qb", contextType: "general", sessionId: "iso-b" }),
    ]);
    const [eventsA, eventsB] = await Promise.all([doneA, doneB]);
    assert.ok(eventsA.every((e) => e.sessionId === "iso-a"));
    assert.ok(eventsB.every((e) => e.sessionId === "iso-b"));
    assert.equal(eventsA.length, 4);
    assert.equal(eventsB.length, 4);
});

test("disconnect cleanup: a dropped client leaves the room; the answer still finishes and is buffered", async () => {
    h.fake.tokens = ["A", "B", "C", "D"];
    h.fake.delayMs = 30;
    const socket = await connected(client(2));
    const first = collect(socket, { until: (e, all) => all.length === 1 });
    await ask(socket, { question: "q", contextType: "general", sessionId: "drop-1" });
    await first;
    assert.equal(copilotNsp.adapter.rooms.get("copilot:drop-1")?.size, 1);
    const sid = socket.id;
    socket.disconnect();
    await h.sleep(20);
    assert.equal(copilotNsp.adapter.rooms.get("copilot:drop-1"), undefined, "room emptied on disconnect");
    assert.ok(![...copilotNsp.sockets.values()].some((s) => s.id === sid), "server dropped the socket");
    await h.sleep(150);
    const s = sessionStore.get("drop-1", 2);
    assert.equal(s.complete, true, "stream finished without a listener");
    assert.equal(s.chunks.map((c) => c.token).join(""), "ABCD");
});

test("20 concurrent clients: 20 users asking at once and 20 subscribers on one session", async () => {
    const original = limiters.chat.limit;
    limiters.chat.limit = 1000;
    try {
        h.fake.delayMs = 5;
        const sockets = await Promise.all(Array.from({ length: 20 }, () => connected(client(2))));
        const finished = sockets.map((s) => collect(s));
        const acks = await Promise.all(sockets.map((s, i) => ask(s, { question: `q${i}`, contextType: "general", sessionId: `many-${i}` })));
        assert.ok(acks.every((a) => a.ok));
        const all = await Promise.all(finished);
        all.forEach((events, i) => {
            assert.ok(events.every((e) => e.sessionId === `many-${i}`), `client ${i} isolated`);
            assert.equal(events.filter((e) => !e.isComplete).map((e) => e.token).join(""), "Hello world");
        });

        // 20 subscribers joining one live session via resume all get the full answer.
        h.fake.tokens = ["a", "b", "c", "d", "e"];
        h.fake.delayMs = 25;
        const owner = await connected(client(2));
        const ownerDone = collect(owner);
        await ask(owner, { question: "shared", contextType: "general", sessionId: "fanout-1" });
        const subscribers = await Promise.all(Array.from({ length: 20 }, () => connected(client(2))));
        const views = subscribers.map((s) => collect(s));
        await Promise.all(subscribers.map((s) => new Promise((r) => s.emit("copilot:resume", { sessionId: "fanout-1", lastSeq: 0 }, r))));
        const results = await Promise.all(views);
        await ownerDone;
        for (const events of results) {
            const tokens = events.filter((e) => !e.isComplete);
            assert.equal(tokens.map((e) => e.token).join(""), "abcde");
            assert.deepEqual(tokens.map((e) => e.seq), [1, 2, 3, 4, 5], "no duplicates or gaps");
        }
    } finally {
        limiters.chat.limit = original;
    }
});

test("premium users use the premium socket limit", async () => {
    const premium = Number(process.env.COPILOT_CHAT_PREMIUM_LIMIT);
    for (let i = 0; i < premium; i += 1) limiters.chatPremium.hit("user:4");
    const instructor = await connected(client(4));
    assert.equal((await ask(instructor, { question: "q", contextType: "general" })).code, "RATE_LIMITED");
    const learner = await connected(client(2));
    assert.equal((await ask(learner, { question: "q", contextType: "general" })).ok, true);
});
