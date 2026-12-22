// J8: live session APIs over the real routes and auth middleware. The
// database is an in-memory stub, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j8-session-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
const JITSI = { JITSI_DOMAIN: "live.thinkzai.test", JITSI_APP_ID: "thinkz", JITSI_JWT_SECRET: "jitsi-test-secret-at-least-32-chars!!" };
Object.assign(process.env, JITSI);
const RECORDING_SECRET = "recording-callback-test-secret-32-chars-min";
process.env.RECORDING_CALLBACK_SECRET = RECORDING_SECRET;

const prisma = require("./config/database");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    2: { id: 2, name: "Inst Ira", email: "ira@x.test", role: "Instructor" },
    3: { id: 3, name: "Inst Other", email: "other@x.test", role: "Instructor" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    5: { id: 5, name: "TA Tara", email: "tara@x.test", role: "TA" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
};
const sessions = new Map();
const attendees = [];

const withCount = (row) => row && { ...row, _count: { attendees: attendees.filter((a) => a.sessionId === row.id).length } };
const filterWhere = (row, where = {}) => Object.entries(where).every(([k, v]) => row[k] === v);

const saved = {};
function stub(model, method, fn) {
    saved[`${model}.${method}`] = prisma[model][method];
    prisma[model][method] = fn;
}
stub("user", "findUnique", async ({ where }) => users[where.id] || null);
stub("liveSession", "create", async ({ data }) => {
    const row = { startedAt: new Date(), createdAt: new Date(), updatedAt: new Date(), endedAt: null, recordingUrl: null, recordingReadyAt: null, ...data };
    sessions.set(row.id, row);
    return row;
});
stub("liveSession", "findUnique", async ({ where }) => withCount(sessions.get(where.id)) || null);
stub("liveSession", "findMany", async ({ where, skip = 0, take = 20 }) =>
    [...sessions.values()].filter((r) => filterWhere(r, where)).slice(skip, skip + take).map(withCount));
stub("liveSession", "count", async ({ where }) => [...sessions.values()].filter((r) => filterWhere(r, where)).length);
stub("liveSession", "update", async ({ where, data }) => {
    const row = sessions.get(where.id);
    Object.assign(row, data, { updatedAt: new Date() });
    return withCount(row);
});
stub("liveSession", "delete", async ({ where }) => {
    const row = sessions.get(where.id);
    sessions.delete(where.id);
    return row;
});
stub("liveAttendee", "upsert", async ({ where, update, create }) => {
    const key = where.sessionId_userId;
    let row = attendees.find((a) => a.sessionId === key.sessionId && a.userId === key.userId);
    if (row) Object.assign(row, update);
    else {
        row = { id: attendees.length + 1, createdAt: new Date(), ...create };
        attendees.push(row);
    }
    return row;
});
stub("liveAttendee", "count", async ({ where }) => attendees.filter((a) => a.sessionId === where.sessionId).length);
stub("liveAttendee", "updateMany", async ({ where, data }) => {
    const rows = attendees.filter((a) => a.sessionId === where.sessionId && a.online === where.online);
    rows.forEach((a) => Object.assign(a, data));
    return { count: rows.length };
});

const sessionRoutes = require("./routes/sessionRoutes");
const service = require("./services/sessionApiService");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        prisma[model][method] = fn;
    }
});

// ---------------- HTTP ----------------
let base;
let server;
const emitted = [];
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.set("io", { emit: (event, payload) => emitted.push([event, payload?.id || payload?.sessionId]) });
    app.use("/api/v1", sessionRoutes);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api/v1/sessions`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, body, headers = {} } = {}) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}
const ADMIN = 1, IRA = 2, OTHER = 3, LEE = 4, TARA = 5, TWO = 6;

async function newSession(as = IRA, extra = {}) {
    const r = await call("POST", "", { as, body: { title: "Java OOP Live", scheduledAt: "2026-12-24T10:00:00Z", durationMinutes: 60, ...extra } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data;
}

// ---------------- create / list / get ----------------

test("TC-J8-01: instructor creates a scheduled session and becomes the host", async () => {
    const s = await newSession(IRA);
    assert.equal(s.status, "scheduled");
    assert.equal(s.hostId, "2");
    assert.equal(s.startedAt, null);
    assert.equal(s.room, service.roomName(s.id));
    assert.ok(emitted.some(([e, id]) => e === "session_created" && id === s.id));
});

test("TC-J8-02: admin can create a session for an instructor (hostId); old startTime field still works", async () => {
    const r = await call("POST", "", { as: ADMIN, body: { title: "Admin made", startTime: "2026-12-25T09:00:00Z", hostId: 3 } });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.hostId, "3");
    assert.ok(r.body.data.scheduledAt);
});

test("TC-J8-03: validation errors are 400 with the field name", async () => {
    for (const [body, field] of [
        [{ title: "ab" }, "title"],
        [{ title: "Valid title", scheduledAt: "tomorrow" }, "scheduledAt"],
        [{ title: "Valid title", durationMinutes: 2 }, "durationMinutes"],
    ]) {
        const r = await call("POST", "", { as: IRA, body });
        assert.equal(r.status, 400, field);
        assert.equal(r.body.field, field);
    }
});

test("TC-J8-04: learners and TAs cannot create sessions; anonymous is 401", async () => {
    assert.equal((await call("POST", "", { body: { title: "Nope nope" } })).status, 401);
    assert.equal((await call("POST", "", { as: LEE, body: { title: "Nope nope" } })).status, 403);
    assert.equal((await call("POST", "", { as: TARA, body: { title: "Nope nope" } })).status, 403);
});

test("TC-J8-05: list is paginated and filterable by status; get returns one session", async () => {
    const s = await newSession();
    const list = await call("GET", "?limit=2&page=1", { as: LEE });
    assert.equal(list.status, 200);
    assert.ok(list.body.data.length <= 2);
    assert.ok(list.body.pagination.total >= 1);
    const scheduled = await call("GET", "?status=scheduled", { as: LEE });
    assert.ok(scheduled.body.data.every((x) => x.status === "scheduled"));
    assert.equal((await call("GET", "?status=weird", { as: LEE })).status, 400);
    const one = await call("GET", `/${s.id}`, { as: LEE });
    assert.equal(one.body.data.id, s.id);
    assert.equal((await call("GET", "/does-not-exist", { as: LEE })).body.code, "SESSION_NOT_FOUND");
});

// ---------------- start / end ----------------

test("TC-J8-06: host instructor starts the session (scheduled -> live); starting again is a no-op", async () => {
    const s = await newSession(IRA);
    const r = await call("PATCH", `/${s.id}/start`, { as: IRA });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, "live");
    assert.ok(r.body.data.startedAt);
    const again = await call("PATCH", `/${s.id}/start`, { as: IRA });
    assert.equal(again.status, 200);
    assert.equal(again.body.message, "Session is already live.");
});

test("TC-J8-07: another instructor cannot start or end someone else's session; admin can", async () => {
    const s = await newSession(IRA);
    assert.equal((await call("PATCH", `/${s.id}/start`, { as: OTHER })).status, 403);
    assert.equal((await call("PATCH", `/${s.id}/start`, { as: ADMIN })).status, 200);
    assert.equal((await call("PATCH", `/${s.id}/end`, { as: OTHER })).status, 403);
    assert.equal((await call("PATCH", `/${s.id}/end`, { as: ADMIN })).status, 200);
});

test("TC-J8-08: ending sets endedAt, duration, and marks everyone offline; ended sessions cannot restart", async () => {
    const s = await newSession(IRA, { durationMinutes: undefined });
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    await call("POST", `/${s.id}/attendance`, { as: LEE });
    const r = await call("PATCH", `/${s.id}/end`, { as: IRA });
    assert.equal(r.body.data.status, "ended");
    assert.ok(r.body.data.endedAt);
    assert.ok(r.body.data.durationMinutes >= 1);
    assert.ok(attendees.filter((a) => a.sessionId === s.id).every((a) => a.online === false));
    const restart = await call("PATCH", `/${s.id}/start`, { as: IRA });
    assert.equal(restart.status, 409);
    assert.equal(restart.body.code, "SESSION_ENDED");
});

test("TC-J8-09: start also works as POST (older clients)", async () => {
    const s = await newSession(IRA);
    assert.equal((await call("POST", `/${s.id}/start`, { as: IRA })).status, 200);
});

// ---------------- attendance ----------------

test("TC-J8-10: attendance only while live; a learner marks themself once (no duplicates)", async () => {
    const s = await newSession(IRA);
    const early = await call("POST", `/${s.id}/attendance`, { as: LEE });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, "SESSION_NOT_LIVE");
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    const first = await call("POST", `/${s.id}/attendance`, { as: LEE });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.userId, "4");
    const second = await call("POST", `/${s.id}/attendance`, { as: LEE });
    assert.equal(second.body.data.attendeeCount, 1);
});

test("TC-J8-11: staff can mark another user; a learner cannot", async () => {
    const s = await newSession(IRA);
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    assert.equal((await call("POST", `/${s.id}/attendance`, { as: LEE, body: { userId: TWO } })).status, 403);
    const byTa = await call("POST", `/${s.id}/attendance`, { as: TARA, body: { userId: TWO } });
    assert.equal(byTa.status, 201);
    assert.equal(byTa.body.data.userName, "Learner Two");
    const missing = await call("POST", `/${s.id}/attendance`, { as: TARA, body: { userId: 999 } });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.field, "userId");
});

// ---------------- join token ----------------

test("TC-J8-12: join-token is a valid Jitsi JWT for the signed-in user, for the session's room", async () => {
    const s = await newSession(IRA);
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    const r = await call("POST", `/${s.id}/join-token`, { as: LEE });
    assert.equal(r.status, 200);
    const claims = jwt.verify(r.body.data.token, JITSI.JITSI_JWT_SECRET, { algorithms: ["HS256"], audience: "jitsi" });
    assert.equal(claims.iss, "thinkz");
    assert.equal(claims.sub, "live.thinkzai.test");
    assert.equal(claims.room, service.roomName(s.id));
    assert.equal(claims.context.user.id, "4");
    assert.equal(claims.moderator, false);
    assert.ok(claims.exp - claims.iat <= 2 * 60 * 60 + 15);
    assert.ok(r.body.data.url.startsWith("https://live.thinkzai.test/"));
});

test("TC-J8-13: host instructor and admin join as moderators; another instructor does not", async () => {
    const s = await newSession(IRA);
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    const mod = async (as) => (await call("POST", `/${s.id}/join-token`, { as })).body.data.moderator;
    assert.equal(await mod(IRA), true);
    assert.equal(await mod(ADMIN), true);
    assert.equal(await mod(OTHER), false);
});

test("TC-J8-14: learners cannot join before start; the host can open the room early; nobody after end", async () => {
    const s = await newSession(IRA);
    const early = await call("POST", `/${s.id}/join-token`, { as: LEE });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, "SESSION_NOT_LIVE");
    assert.equal((await call("POST", `/${s.id}/join-token`, { as: IRA })).status, 200);
    await call("PATCH", `/${s.id}/end`, { as: IRA });
    assert.equal((await call("POST", `/${s.id}/join-token`, { as: IRA })).body.code, "SESSION_ENDED");
});

test("TC-J8-15: join-token needs sign-in, and returns 503 when Jitsi is not configured", async () => {
    const s = await newSession(IRA);
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    assert.equal((await call("POST", `/${s.id}/join-token`)).status, 401);
    const keep = process.env.JITSI_JWT_SECRET;
    delete process.env.JITSI_JWT_SECRET;
    try {
        const r = await call("GET", `/${s.id}/join-token`, { as: LEE });
        assert.equal(r.status, 503);
        assert.equal(r.body.code, "JITSI_NOT_CONFIGURED");
    } finally {
        process.env.JITSI_JWT_SECRET = keep;
    }
});

// ---------------- recording ----------------

test("TC-J8-16: recording status moves NOT_AVAILABLE -> RECORDING_IN_PROGRESS -> PROCESSING -> READY", async () => {
    const s = await newSession(IRA);
    const status = async () => (await call("GET", `/${s.id}/recording`, { as: LEE })).body.data.status;
    assert.equal(await status(), "NOT_AVAILABLE");
    await call("PATCH", `/${s.id}/start`, { as: IRA });
    assert.equal(await status(), "RECORDING_IN_PROGRESS");
    await call("PATCH", `/${s.id}/end`, { as: IRA });
    assert.equal(await status(), "PROCESSING");
    const cb = await call("POST", "/callback/recording", {
        headers: { "x-recording-callback-secret": RECORDING_SECRET },
        body: { sessionId: s.id, recordingUrl: "https://recordings.example.test/a.mp4" },
    });
    assert.equal(cb.status, 200);
    const done = (await call("GET", `/${s.id}/recording`, { as: LEE })).body.data;
    assert.equal(done.status, "READY");
    assert.equal(done.recordingUrl, "https://recordings.example.test/a.mp4");
    assert.ok(done.readyAt);
});

test("TC-J8-17: recording callback rejects user tokens, wrong secrets and non-https URLs", async () => {
    const s = await newSession(IRA);
    const body = { sessionId: s.id, recordingUrl: "https://recordings.example.test/b.mp4" };
    assert.equal((await call("POST", "/callback/recording", { as: ADMIN, body })).status, 401);
    assert.equal((await call("POST", "/callback/recording", { headers: { "x-recording-callback-secret": "wrong" }, body })).status, 401);
    const http = await call("POST", "/callback/recording", {
        headers: { "x-recording-callback-secret": RECORDING_SECRET },
        body: { sessionId: s.id, recordingUrl: "http://insecure.example.test/b.mp4" },
    });
    assert.equal(http.status, 400);
    assert.equal(http.body.field, "recordingUrl");
    const unknown = await call("POST", "/callback/recording", {
        headers: { "x-recording-callback-secret": RECORDING_SECRET },
        body: { sessionId: "nope", recordingUrl: "https://recordings.example.test/c.mp4" },
    });
    assert.equal(unknown.status, 404);
});

// ---------------- service-level ----------------

test("TC-J8-18: admin update and delete (cannot delete a live session)", async () => {
    const s = await newSession(IRA);
    const updated = await service.updateSession(s.id, { title: "Renamed session" });
    assert.equal(updated.title, "Renamed session");
    await service.startSession(s.id, users[ADMIN]);
    await assert.rejects(service.deleteSession(s.id), { code: "SESSION_LIVE" });
    await service.endSession(s.id, users[ADMIN]);
    await service.deleteSession(s.id);
    await assert.rejects(service.getSession(s.id), { code: "SESSION_NOT_FOUND" });
});
