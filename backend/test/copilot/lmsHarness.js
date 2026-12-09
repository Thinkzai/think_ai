/*
 * Shared harness for copilot integration tests (TC-014).
 *
 * - A fake OpenAI server that streams real SSE chunks (configurable).
 * - An in-memory stand-in for the Prisma client (config/database).
 * - JWT helpers for the seeded users.
 *
 * Load this module BEFORE any app module so the stubs and env apply.
 */
const http = require("node:http");
const path = require("node:path");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET = "copilot-test-secret";
process.env.OPENAI_API_KEY = "sk-test-not-a-real-key-copilot";
process.env.COPILOT_CHAT_LIMIT = process.env.COPILOT_CHAT_LIMIT || "6";
process.env.COPILOT_HINT_LIMIT = process.env.COPILOT_HINT_LIMIT || "2";
process.env.COPILOT_GENERATE_LIMIT = process.env.COPILOT_GENERATE_LIMIT || "3";
delete process.env.COPILOT_SECRET_ID;
delete process.env.ALLOW_DEMO_AUTH;

// ---------------- database stub ----------------
const users = [
    { id: 1, email: "admin@test.local", name: "Ada Admin", role: "Admin" },
    { id: 2, email: "learner@test.local", name: "Lee Learner", role: "Learner" },
    { id: 3, email: "other@test.local", name: "Otto Other", role: "Learner" },
    { id: 4, email: "inst@test.local", name: "Ina Instructor", role: "Instructor" },
    { id: 5, email: "ta@test.local", name: "Tom TA", role: "TA" },
    { id: 6, email: "mod@test.local", name: "Mo Moderator", role: "Moderator" },
];
const lessons = {
    10: {
        id: 10,
        title: "Closures",
        description: "Functions remember variables",
        content: "A closure captures variables from its enclosing scope.",
        updatedAt: new Date("2026-11-01T00:00:00Z"),
        module: { courseId: 100, title: "Functions", course: { title: "JavaScript Basics" } },
    },
    11: {
        id: 11,
        title: "Huge lesson",
        description: null,
        content: "x".repeat(50000),
        updatedAt: new Date("2026-11-01T00:00:00Z"),
        module: { courseId: 100, title: "Big", course: { title: "JavaScript Basics" } },
    },
};
const enrollments = [{ id: 1, studentEmail: "Learner@Test.local", courseAccess: true, status: "active", courseId: 100 }];
const dbCalls = { lessonFull: 0 };

const db = {
    copilotInteraction: { create: async () => ({}) },
    copilotLessonActivity: { upsert: async () => ({}) },
    user: {
        findUnique: async ({ where }) => users.find((u) => u.id === where.id) || null,
    },
    lesson: {
        findUnique: async ({ where, select }) => {
            const lesson = lessons[where.id];
            if (!lesson) return null;
            if (select?.content) dbCalls.lessonFull += 1;
            return lesson;
        },
    },
    enrollment: {
        findMany: async () => [],
        findFirst: async ({ where }) => {
            const email = where.studentEmail.equals.toLowerCase();
            return enrollments.find(
                (e) => e.studentEmail.toLowerCase() === email && e.courseAccess === where.courseAccess && e.courseId === where.batch.courseId && where.enrollmentStatus.in.includes(e.status.toUpperCase())
            ) || null;
        },
    },
};
const dbPath = require.resolve(path.join(__dirname, "..", "..", "config", "database"));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };

// ---------------- fake OpenAI ----------------
const fake = {
    mode: "stream",
    tokens: ["Hel", "lo", " world"],
    delayMs: 0,
    usage: { prompt_tokens: 42, completion_tokens: 3 },
    requests: [],
};

function resetFake() {
    fake.mode = "stream";
    fake.tokens = ["Hel", "lo", " world"];
    fake.delayMs = 0;
    fake.usage = { prompt_tokens: 42, completion_tokens: 3 };
    fake.requests.length = 0;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startFakeOpenAI() {
    const server = http.createServer(async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : {};
        fake.requests.push({ url: req.url, auth: req.headers.authorization, body });

        const status = /^status:(\d+)$/.exec(fake.mode);
        if (status) {
            res.writeHead(Number(status[1]), { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: { message: "Incorrect API key provided: sk-test-not-a-real-key-copilot" } }));
        }

        res.writeHead(200, { "Content-Type": "text/event-stream" });
        for (let i = 0; i < fake.tokens.length; i += 1) {
            if (fake.delayMs) await sleep(fake.delayMs);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: fake.tokens[i] } }] })}\n\n`);
            if (fake.mode === "midstream-error" && i === 0) {
                await sleep(50); // let the first token reach the client
                res.socket.destroy();
                return;
            }
        }
        if (fake.usage) res.write(`data: ${JSON.stringify({ choices: [], usage: fake.usage })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
    });
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
            resolve(server);
        });
    });
}

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
const auth = (id) => ({ Authorization: `Bearer ${tokenFor(id)}` });

/** Parses an SSE body into [{ event, data }]. */
function parseSse(text) {
    return text.split("\n\n").filter((b) => b.trim()).map((block) => {
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        return { event, data: data ? JSON.parse(data) : null };
    });
}

module.exports = { db, users, lessons, dbCalls, fake, resetFake, startFakeOpenAI, tokenFor, auth, parseSse, sleep };
