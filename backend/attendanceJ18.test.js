// J18: automatic attendance from live classes, over the real routes and auth
// middleware. The database is an in-memory fake, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j18-attendance-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
delete process.env.ATTENDANCE_LATE_AFTER_SECONDS;
delete process.env.ATTENDANCE_MIN_PERCENT;

// ---------------- in-memory tables ----------------
const db = {
    user: [
        { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin", status: "ACTIVE" },
        { id: 2, name: "Inst Ira", email: "ira@x.test", role: "Instructor", status: "ACTIVE" },
        { id: 3, name: "TA Tara", email: "tara@x.test", role: "TA", status: "ACTIVE" },
        { id: 11, name: "Asha", email: "asha@x.test", role: "Learner", status: "ACTIVE" },
        { id: 12, name: "Bala", email: "BALA@x.test", role: "Learner", status: "ACTIVE" },
        { id: 13, name: "Chitra", email: "chitra@x.test", role: "Learner", status: "ACTIVE" },
        { id: 14, name: "Dev", email: "dev@x.test", role: "Learner", status: "ACTIVE" },
        { id: 15, name: "Esha", email: "esha@x.test", role: "Learner", status: "ACTIVE" },
    ],
    course: [{ id: 100, title: "Python" }, { id: 200, title: "Java" }],
    batch: [{ id: 10, name: "Python Jan", courseId: 100 }, { id: 20, name: "Java Jan", courseId: 200 }],
    enrollment: [
        { id: 101, batchId: 10, studentName: "Asha", studentEmail: "asha@x.test", courseAccess: true, enrollmentStatus: "ACTIVE" },
        { id: 102, batchId: 10, studentName: "Bala", studentEmail: "bala@x.test", courseAccess: true, enrollmentStatus: "ACTIVE" },
        { id: 103, batchId: 10, studentName: "Chitra", studentEmail: "chitra@x.test", courseAccess: true, enrollmentStatus: "ACTIVE" },
        { id: 104, batchId: 10, studentName: "Dev", studentEmail: "dev@x.test", courseAccess: false, enrollmentStatus: "PENDING" },
        { id: 105, batchId: 10, studentName: "Esha", studentEmail: "esha@x.test", courseAccess: true, enrollmentStatus: "DROPPED" },
        { id: 201, batchId: 20, studentName: "Asha", studentEmail: "asha@x.test", courseAccess: true, enrollmentStatus: "ACTIVE" },
    ],
    liveSession: [],
    liveAttendee: [],
    attendanceRecord: [],
    adminAuditLog: [],
};
let nextId = 1;

const isObj = (v) => v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v);
const val = (v) => (v instanceof Date ? v.getTime() : v);
function matchValue(actual, cond) {
    if (!isObj(cond)) return val(actual) === val(cond);
    return Object.entries(cond).every(([op, v]) => {
        if (op === "in") return v.map(val).includes(val(actual));
        if (op === "notIn") return !v.map(val).includes(val(actual));
        if (op === "not") return val(actual) !== val(v);
        if (op === "equals") return cond.mode === "insensitive" ? String(actual).toLowerCase() === String(v).toLowerCase() : actual === v;
        if (op === "mode") return true;
        if (op === "gte") return actual != null && val(actual) >= val(v);
        if (op === "lte") return actual != null && val(actual) <= val(v);
        throw new Error(`fake prisma: unsupported operator ${op}`);
    });
}
function match(table, row, where = {}) {
    return Object.entries(where).every(([key, cond]) => {
        if (key === "OR") return cond.some((w) => match(table, row, w));
        if (key === "batch" && table === "liveSession") {
            const batch = db.batch.find((b) => b.id === row.batchId);
            return Boolean(batch) && match("batch", batch, cond);
        }
        if (key.includes("_") && isObj(cond) && !("in" in cond)) return match(table, row, cond); // compound unique
        return matchValue(row[key], cond);
    });
}
const withBatch = (row) => {
    const batch = db.batch.find((b) => b.id === row.batchId);
    return { ...row, batch: batch ? { id: batch.id, name: batch.name, course: db.course.find((c) => c.id === batch.courseId) } : null };
};
const unique = (table, where) => {
    const rows = db[table].filter((r) => match(table, r, where));
    if (rows.length > 1) throw new Error(`fake prisma: ${table} unique matched ${rows.length}`);
    return rows[0] || null;
};
function uniqueConflict(table, row) {
    if (table !== "attendanceRecord") return false;
    return db.attendanceRecord.some((r) => r !== row && (
        (r.sessionId && r.sessionId === row.sessionId && r.enrollmentId === row.enrollmentId)
        || (r.enrollmentId === row.enrollmentId && val(r.sessionDate) === val(row.sessionDate) && r.sessionTitle === row.sessionTitle)));
}
function model(table, extra = {}) {
    const decorate = (row, include) => (row && include && (table === "liveSession" || (table === "enrollment" && include.batch)) ? withBatch(row) : row && include && include.enrollment ? { ...row, enrollment: db.enrollment.find((e) => e.id === row.enrollmentId) } : row ? { ...row } : row);
    return {
        findUnique: async ({ where, include, select }) => decorate(unique(table, where), include || select || null),
        findFirst: async ({ where }) => db[table].find((r) => match(table, r, where)) || null,
        findMany: async ({ where = {}, include, select } = {}) => db[table].filter((r) => match(table, r, where)).map((r) => decorate(r, include || select || null)),
        count: async ({ where = {} } = {}) => db[table].filter((r) => match(table, r, where)).length,
        create: async ({ data }) => {
            const row = { id: data.id ?? nextId++, createdAt: new Date(), ...data };
            if (uniqueConflict(table, row)) throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
            db[table].push(row);
            return { ...row };
        },
        update: async ({ where, data }) => {
            const row = unique(table, where);
            if (!row) throw new Error(`fake prisma: ${table} row not found`);
            Object.assign(row, data);
            return { ...row };
        },
        groupBy: async ({ by, where }) => {
            const groups = new Map();
            for (const r of db[table].filter((x) => match(table, x, where))) {
                const key = by.map((k) => r[k]).join("|");
                if (!groups.has(key)) groups.set(key, { ...Object.fromEntries(by.map((k) => [k, r[k]])), _count: { _all: 0 } });
                groups.get(key)._count._all += 1;
            }
            return [...groups.values()];
        },
        ...extra,
    };
}
const fake = {
    user: model("user"),
    batch: model("batch"),
    enrollment: model("enrollment"),
    liveSession: model("liveSession"),
    attendanceRecord: model("attendanceRecord", {
        findUnique: async ({ where }) => {
            const key = where.sessionId_enrollmentId || where.enrollmentId_sessionDate_sessionTitle || where;
            const row = unique("attendanceRecord", key);
            return row ? { ...row } : null;
        },
    }),
    liveAttendee: model("liveAttendee", {
        upsert: async ({ where, create, update }) => {
            const row = unique("liveAttendee", where.sessionId_userId);
            if (row) return Object.assign(row, update);
            const created = { id: nextId++, createdAt: new Date(), ...create };
            db.liveAttendee.push(created);
            return created;
        },
    }),
    adminAuditLog: model("adminAuditLog"),
};
require.cache[path.join(__dirname, "config", "database.js")] = { id: "db", filename: "db", loaded: true, exports: fake };

const attendance = require("./services/attendanceService");
const attendanceRoutes = require("./routes/attendanceRoutes");

// ---------------- helpers ----------------
const MIN = 60 * 1000;
function addSession({ id, batchId = 10, status = "live", startedAt = new Date(Date.now() - 30 * MIN), title = "Loops" }) {
    db.liveSession.push({ id, title, hostId: "2", batchId, status, startedAt, endedAt: null, createdAt: startedAt, scheduledAt: null, durationMinutes: 60 });
}
function join(sessionId, userId, at) {
    db.liveAttendee.push({ id: nextId++, sessionId, userId: String(userId), userName: "x", online: true, createdAt: at });
}
const sessionRow = (id) => db.liveSession.find((s) => s.id === id);
const recordOf = (sessionId, enrollmentId) => db.attendanceRecord.find((r) => r.sessionId === sessionId && r.enrollmentId === enrollmentId);
const user = (id) => db.user.find((u) => u.id === id);

let server;
let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/attendance", attendanceRoutes);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR", message: error.message }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}/api/attendance`;
});
test.after(() => server.close());

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, url, userId, body) {
    const res = await fetch(base + url, {
        method,
        headers: { "content-type": "application/json", ...(userId ? { authorization: `Bearer ${tokenFor(userId)}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, json, text, headers: res.headers };
}

// ---------------- tests ----------------
test("TC-J18-01: joining within 1 minute is Present, later is Late with minutes", () => {
    const start = new Date("2026-12-28T10:00:00Z");
    assert.deepEqual(attendance.classify(new Date("2026-12-28T09:55:00Z"), start), { status: "PRESENT", lateMinutes: null });
    assert.deepEqual(attendance.classify(new Date("2026-12-28T10:01:00Z"), start), { status: "PRESENT", lateMinutes: null });
    assert.deepEqual(attendance.classify(new Date("2026-12-28T10:01:01Z"), start), { status: "TARDY", lateMinutes: 1 });
    assert.deepEqual(attendance.classify(new Date("2026-12-28T10:12:30Z"), start), { status: "TARDY", lateMinutes: 12 });
});

test("TC-J18-02: joins are recorded automatically; the first join counts", async () => {
    addSession({ id: "s-auto" });
    const start = sessionRow("s-auto").startedAt;
    join("s-auto", 11, new Date(start.getTime() + 20 * 1000)); // on time
    join("s-auto", 12, new Date(start.getTime() + 7 * MIN)); // late; email differs in case
    join("s-auto", 2, new Date(start.getTime())); // the instructor is not a learner
    await attendance.recordJoin("s-auto");
    assert.equal(recordOf("s-auto", 101).status, "PRESENT");
    assert.equal(recordOf("s-auto", 101).source, "AUTO");
    assert.equal(recordOf("s-auto", 102).status, "TARDY");
    assert.equal(recordOf("s-auto", 102).lateMinutes, 7);
    assert.equal(db.attendanceRecord.filter((r) => r.sessionId === "s-auto").length, 2);

    // Leaving and rejoining later changes nothing.
    db.liveAttendee.find((a) => a.sessionId === "s-auto" && a.userId === "11").createdAt = new Date(start.getTime() + 40 * MIN);
    await attendance.recordJoin("s-auto");
    assert.equal(recordOf("s-auto", 101).status, "PRESENT");
});

test("TC-J18-03: while live, a learner who has not joined shows 'Not joined yet', not Absent", async () => {
    const res = await call("GET", "/session/s-auto", 2);
    assert.equal(res.status, 200);
    const byId = Object.fromEntries(res.json.data.students.map((s) => [s.enrollmentId, s]));
    assert.equal(byId[103].status, "NOT_JOINED");
    assert.equal(byId[102].label, "Late");
    assert.equal(byId[104], undefined, "no course access = not expected");
    assert.equal(byId[105], undefined, "dropped = not expected");
    assert.deepEqual(
        { students: res.json.data.totals.students, present: res.json.data.totals.present, late: res.json.data.totals.late, notJoined: res.json.data.totals.notJoined },
        { students: 3, present: 1, late: 1, notJoined: 1 },
    );
});

test("TC-J18-04: when the class ends, everyone who never joined is Absent", async () => {
    sessionRow("s-auto").status = "ended";
    const result = await attendance.onSessionEnded("s-auto");
    assert.deepEqual(result, { finalized: true, absent: 1 });
    assert.equal(recordOf("s-auto", 103).status, "ABSENT");
    assert.equal(recordOf("s-auto", 103).joinedAt, null);
    // Running it again does not double-count.
    assert.deepEqual(await attendance.onSessionEnded("s-auto"), { finalized: true, absent: 0 });
});

test("TC-J18-05: a class without a batch is not tracked and never fails the hooks", async () => {
    addSession({ id: "s-nobatch", batchId: null });
    join("s-nobatch", 11, new Date());
    assert.deepEqual(await attendance.recordJoin("s-nobatch"), { synced: 0 });
    assert.deepEqual(await attendance.onSessionEnded("missing-id"), { finalized: false });
    const res = await call("GET", "/session/s-nobatch", 1);
    assert.equal(res.json.data.tracked, false);
    assert.equal(db.attendanceRecord.filter((r) => r.sessionId === "s-nobatch").length, 0);
});

test("TC-J18-06: POST /mark lets a learner mark themself only while live and only in their batch", async () => {
    addSession({ id: "s-mark", startedAt: new Date(Date.now() - 10 * MIN) });
    let res = await call("POST", "/mark", 13, { sessionId: "s-mark" });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.record.label, "Late");
    assert.ok(res.json.data.record.lateMinutes >= 9);

    res = await call("POST", "/mark", 14, { sessionId: "s-mark" }); // pending, but same batch -> enrollment found by email
    // Dev is in the batch (pending), so marking works but Dev is not expected in the roster.
    assert.equal(res.status, 200);

    db.user.push({ id: 16, name: "Outsider", email: "out@x.test", role: "Learner", status: "ACTIVE" });
    res = await call("POST", "/mark", 16, { sessionId: "s-mark" });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, "NOT_ENROLLED");

    res = await call("POST", "/mark", 11, { sessionId: "s-auto" }); // ended
    assert.equal(res.status, 409);
    assert.equal(res.json.code, "SESSION_NOT_LIVE");
    res = await call("POST", "/mark", 11, { sessionId: "s-nobatch" });
    assert.equal(res.json.code, "SESSION_NOT_TRACKED");
    res = await call("POST", "/mark", null, { sessionId: "s-mark" });
    assert.equal(res.status, 401);
});

test("TC-J18-07: learners cannot correct records; staff must give a reason", async () => {
    let res = await call("POST", "/mark", 11, { sessionId: "s-auto", enrollmentId: 103, status: "PRESENT", reason: "please" });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, "FORBIDDEN");

    res = await call("POST", "/mark", 2, { sessionId: "s-auto", enrollmentId: 103, status: "PRESENT" });
    assert.equal(res.status, 400);
    assert.equal(res.json.field, "reason");

    res = await call("POST", "/mark", 2, { sessionId: "s-auto", enrollmentId: 103, status: "MAYBE", reason: "network issue" });
    assert.equal(res.json.field, "status");

    res = await call("POST", "/mark", 2, { sessionId: "s-auto", enrollmentId: 201, status: "PRESENT", reason: "network issue" });
    assert.equal(res.status, 404, "learner from another batch");
});

test("TC-J18-08: a correction is saved, labelled, audit-logged, and never undone by automatic tracking", async () => {
    const res = await call("POST", "/mark", 3, { sessionId: "s-auto", enrollmentId: 103, status: "late", reason: "Joined from a friend's phone" });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.corrected, true);
    assert.equal(res.json.data.previousStatus, "ABSENT");
    assert.equal(res.json.data.record.status, "TARDY");
    assert.equal(res.json.data.record.source, "CORRECTED");

    const log = db.adminAuditLog.at(-1);
    assert.equal(log.action, "attendance.correct");
    assert.equal(log.actorId, 3);
    assert.deepEqual({ from: log.details.from, to: log.details.to, reason: log.details.reason }, { from: "ABSENT", to: "TARDY", reason: "Joined from a friend's phone" });

    await attendance.onSessionEnded("s-auto");
    assert.equal(recordOf("s-auto", 103).status, "TARDY");
});

test("TC-J18-09: GET /user/me shows today's classes and the % per course; learners cannot see others", async () => {
    let res = await call("GET", "/user/me", 12);
    assert.equal(res.status, 200);
    const python = res.json.data.courses.find((c) => c.course.id === 100);
    assert.equal(python.classesHeld, 1);
    assert.equal(python.attended, 1);
    assert.equal(python.late, 1);
    assert.equal(python.attendancePercentage, 100);
    assert.equal(python.requiredPercentage, 75);
    assert.ok(res.json.data.today.some((c) => c.sessionId === "s-auto" && c.label === "Late"));

    res = await call("GET", "/user/11", 12);
    assert.equal(res.status, 403);
    res = await call("GET", "/user/12", 2);
    assert.equal(res.status, 200, "staff can see a learner");
});

test("TC-J18-10: GET /sessions and /summary are staff-only and count correctly", async () => {
    let res = await call("GET", "/sessions?status=ended", 12);
    assert.equal(res.status, 403);
    res = await call("GET", "/sessions?status=ended", 1);
    const row = res.json.data.find((s) => s.id === "s-auto");
    assert.deepEqual(row.counts, { present: 1, late: 2, absent: 0, excused: 0 });

    // A second ended class where only Asha joins -> Bala and Chitra at 50%.
    addSession({ id: "s-two", startedAt: new Date(Date.now() - 120 * MIN), title: "Functions" });
    join("s-two", 11, sessionRow("s-two").startedAt);
    sessionRow("s-two").status = "ended";
    await attendance.onSessionEnded("s-two");

    res = await call("GET", "/summary?courseId=100", 1);
    assert.equal(res.status, 200);
    const { totals, batches, belowRequired } = res.json.data;
    assert.equal(totals.classesHeld, 2);
    assert.deepEqual({ present: totals.present, late: totals.late, absent: totals.absent }, { present: 2, late: 2, absent: 2 });
    assert.equal(batches[0].batch.id, 10);
    assert.deepEqual(belowRequired.map((l) => [l.enrollmentId, l.attendancePercentage]).sort(), [[102, 50], [103, 50]]);

    res = await call("GET", "/summary?from=not-a-date", 1);
    assert.equal(res.status, 400);
});

test("TC-J18-11: the certificate needs 75% only in courses that held classes", async () => {
    assert.deepEqual(await attendance.certificateRequirement(101), { applicable: true, percentage: 100, required: 75, requirementMet: true });
    assert.deepEqual(await attendance.certificateRequirement(102), { applicable: true, percentage: 50, required: 75, requirementMet: false });
    assert.deepEqual(await attendance.certificateRequirement(201), { applicable: false, percentage: null, required: 75, requirementMet: true });
    // Excused classes are left out of the count.
    await call("POST", "/mark", 2, { sessionId: "s-two", enrollmentId: 102, status: "EXCUSED", reason: "Medical leave" });
    assert.equal((await attendance.certificateRequirement(102)).percentage, 100);
});

test("TC-J18-12: CSV report is staff-only, opens in Excel and blocks formulas", async () => {
    db.enrollment.find((e) => e.id === 103).studentName = "=HYPERLINK(\"x\")";
    const res = await call("GET", "/report/s-auto/csv", 2);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/csv/);
    assert.match(res.headers.get("content-disposition"), /attachment; filename="attendance-Loops-s-auto\.csv"/);
    assert.ok(res.text.startsWith("Class,Course,Batch"));
    assert.ok((await attendance.sessionCsv(user(2), "s-auto")).csv.startsWith("\uFEFF"), "BOM so Excel reads UTF-8");
    assert.ok(res.text.includes("Late"));
    assert.ok(res.text.includes("\"'=HYPERLINK(\"\"x\"\")\""), "formula is neutralised");
    assert.ok(res.text.includes("Corrected"));
    db.enrollment.find((e) => e.id === 103).studentName = "Chitra";
    assert.equal((await call("GET", "/report/s-auto/csv", 11)).status, 403);
    assert.equal((await call("GET", "/report/nope/csv", 2)).status, 404);
});

test("TC-J18-13: linking a class to a batch records joins so far; moving a class with records is refused", async () => {
    addSession({ id: "s-link", batchId: null, startedAt: new Date(Date.now() - 5 * MIN) });
    join("s-link", 11, sessionRow("s-link").startedAt);
    let res = await call("PUT", "/session/s-link/batch", 12, { batchId: 10 });
    assert.equal(res.status, 403);
    res = await call("PUT", "/session/s-link/batch", 2, { batchId: 999 });
    assert.equal(res.status, 404);
    res = await call("PUT", "/session/s-link/batch", 2, { batchId: 10 });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.batch.id, 10);
    assert.equal(recordOf("s-link", 101).status, "PRESENT");
    res = await call("PUT", "/session/s-link/batch", 1, { batchId: 20 });
    assert.equal(res.status, 409);
    assert.equal(res.json.code, "ATTENDANCE_EXISTS");
});

test("TC-J18-14: a hand-made register record for the same class is linked, not duplicated", async () => {
    addSession({ id: "s-hand", startedAt: new Date("2026-12-20T09:00:00Z"), title: "Hand Class" });
    db.attendanceRecord.push({
        id: nextId++, sessionId: null, enrollmentId: 101, sessionDate: new Date("2026-12-20T00:00:00Z"),
        sessionTitle: "Hand Class", status: "EXCUSED", source: "MANUAL", joinedAt: null, lateMinutes: null,
    });
    join("s-hand", 11, new Date("2026-12-20T09:00:10Z"));
    await attendance.recordJoin("s-hand");
    const rows = db.attendanceRecord.filter((r) => r.enrollmentId === 101 && r.sessionTitle === "Hand Class");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sessionId, "s-hand");
    assert.equal(rows[0].status, "EXCUSED", "the hand-made status is kept");
});

test("TC-J18-15: the late threshold and minimum % come from the environment", () => {
    process.env.ATTENDANCE_LATE_AFTER_SECONDS = "300";
    process.env.ATTENDANCE_MIN_PERCENT = "80";
    try {
        const start = new Date("2026-12-28T10:00:00Z");
        assert.equal(attendance.classify(new Date("2026-12-28T10:04:00Z"), start).status, "PRESENT");
        assert.equal(attendance.minPercent(), 80);
    } finally {
        delete process.env.ATTENDANCE_LATE_AFTER_SECONDS;
        delete process.env.ATTENDANCE_MIN_PERCENT;
    }
});

test("TC-J18-16: every J18 route needs a signed-in user", async () => {
    for (const [m, u] of [["GET", "/sessions"], ["GET", "/session/s-auto"], ["GET", "/user/me"], ["GET", "/summary"], ["GET", "/report/s-auto/csv"], ["PUT", "/session/s-auto/batch"]]) {
        assert.equal((await call(m, u, null)).status, 401, `${m} ${u}`);
    }
});

test("TC-J18-17: the session and live-studio flows call the attendance hooks", () => {
    const fs = require("node:fs");
    const live = fs.readFileSync(path.join(__dirname, "src/live/liveService.js"), "utf8");
    const api = fs.readFileSync(path.join(__dirname, "services/sessionApiService.js"), "utf8");
    for (const hook of ["recordJoin", "onSessionStarted", "onSessionEnded"]) {
        assert.ok(live.includes(`attendanceHook("${hook}"`), `live studio ${hook}`);
        assert.ok(api.includes(`attendanceHook("${hook}"`), `session API ${hook}`);
    }
});
