// J10: enrollment APIs over the real routes and auth middleware. The database
// is an in-memory stub, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j10-enrollment-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";

const prisma = require("./config/database");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    2: { id: 2, name: "Inst Ira", email: "ira@x.test", role: "Instructor" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
    7: { id: 7, name: "Paid Pia", email: "pia@x.test", role: "Learner" },
};
const ADMIN = 1, IRA = 2, LEE = 4, TWO = 6, PIA = 7;

const courses = {
    1: { id: 1, title: "Java", status: "ACTIVE" },
    2: { id: 2, title: "Draft", status: "INACTIVE" },
    3: { id: 3, title: "Python", status: "ACTIVE" },
};
const batches = {
    10: { id: 10, name: "Java A", courseId: 1, capacity: 2, status: "ACTIVE", startDate: new Date("2027-01-01") },
    11: { id: 11, name: "Java B", courseId: 1, capacity: 1, status: "ACTIVE", startDate: new Date("2027-02-01") },
    12: { id: 12, name: "Java old", courseId: 1, capacity: 5, status: "INACTIVE", startDate: new Date("2026-01-01") },
    20: { id: 20, name: "Draft A", courseId: 2, capacity: 5, status: "ACTIVE", startDate: new Date("2027-01-01") },
    30: { id: 30, name: "Py A", courseId: 3, capacity: 1, status: "ACTIVE", startDate: new Date("2027-01-01") },
};
let nextId = 100;
const enrollments = new Map();
const history = {}; // enrollmentId -> { lessonProgress, ... }
function addEnrollment(data) {
    const row = { id: nextId++, enrollmentStatus: "ENROLLED", courseAccess: false, enrolledAt: new Date(), ...data };
    enrollments.set(row.id, row);
    return row;
}
// Lee already holds one of the two seats in Java A.
const leeJava = addEnrollment({ studentName: "Learner Lee", studentEmail: "Lee@X.test", batchId: 10, courseAccess: true });
// A cancelled row in Java A does not hold a seat.
addEnrollment({ studentName: "Gone", studentEmail: "gone@x.test", batchId: 10, enrollmentStatus: "CANCELLED" });

const payments = [
    { id: 1, providerPaymentId: "pay_1", userId: PIA, email: "pia@x.test", courseId: 3, status: "CAPTURED", createdAt: new Date() },
    { id: 2, providerPaymentId: "pay_2", userId: LEE, email: "lee@x.test", courseId: 1, status: "CAPTURED", createdAt: new Date() },
    { id: 3, providerPaymentId: "pay_3", userId: TWO, email: "two@x.test", courseId: 1, status: "FAILED", createdAt: new Date() },
];

const lower = (v) => String(v ?? "").toLowerCase();
const strMatch = (value, cond) => {
    if (cond === undefined) return true;
    if (typeof cond === "string") return value === cond;
    if (cond.equals !== undefined) return lower(value) === lower(cond.equals);
    if (cond.contains !== undefined) return lower(value).includes(lower(cond.contains));
    if (cond.notIn) return !cond.notIn.includes(value);
    if (cond.in) return cond.in.includes(value);
    return true;
};
function matchEnrollment(row, where = {}) {
    if (where.id?.not !== undefined && row.id === where.id.not) return false;
    if (where.batchId !== undefined && row.batchId !== where.batchId) return false;
    if (where.batch?.courseId !== undefined && batches[row.batchId]?.courseId !== where.batch.courseId) return false;
    if (!strMatch(row.studentEmail, where.studentEmail)) return false;
    if (!strMatch(row.enrollmentStatus, where.enrollmentStatus)) return false;
    if (where.OR && !where.OR.some((c) => Object.entries(c).every(([k, v]) => strMatch(row[k], v)))) return false;
    return true;
}
const withBatch = (row) => row && { ...row, batch: { ...batches[row.batchId], course: courses[batches[row.batchId].courseId] } };
const page = (rows, { skip = 0, take } = {}) => rows.slice(skip, take === undefined ? undefined : skip + take);

const saved = {};
function stub(model, method, fn) {
    const target = model ? prisma[model] : prisma;
    saved[`${model || "$"}.${method}`] = target[method];
    target[method] = fn;
}
const locks = [];
stub(null, "$transaction", async (fn) => fn(prisma));
stub(null, "$queryRaw", async (strings, ...values) => {
    locks.push(values[0]);
    return [];
});
stub("user", "findUnique", async ({ where }) => users[where.id] || null);
stub("user", "findFirst", async ({ where }) => Object.values(users).find((u) => strMatch(u.email, where.email)) || null);
stub("course", "findUnique", async ({ where }) => courses[where.id] || null);
stub("batch", "findUnique", async ({ where }) => (batches[where.id] ? { ...batches[where.id], course: courses[batches[where.id].courseId] } : null));
stub("batch", "findMany", async ({ where }) =>
    Object.values(batches)
        .filter((b) => b.courseId === where.courseId && b.status === where.status && (where.id?.not === undefined || b.id !== where.id.not))
        .sort((a, b) => a.startDate - b.startDate)
        .map((b) => ({ ...b, course: courses[b.courseId] })));
stub("enrollment", "count", async ({ where }) => [...enrollments.values()].filter((r) => matchEnrollment(r, where)).length);
stub("enrollment", "findFirst", async ({ where }) => [...enrollments.values()].find((r) => matchEnrollment(r, where)) || null);
stub("enrollment", "findMany", async ({ where, skip, take }) =>
    page([...enrollments.values()].filter((r) => matchEnrollment(r, where)).sort((a, b) => b.id - a.id), { skip, take }).map(withBatch));
stub("enrollment", "findUnique", async ({ where }) => {
    const row = enrollments.get(where.id);
    if (!row) return null;
    const h = history[row.id] || {};
    return { ...withBatch(row), certificate: h.certificate ? { id: 1 } : null, _count: { lessonProgress: h.lessonProgress || 0, assessmentSubmissions: 0, attendanceRecords: 0, lmsNotes: 0 } };
});
stub("enrollment", "create", async ({ data }) => withBatch(addEnrollment(data)));
stub("enrollment", "update", async ({ where, data }) => withBatch(Object.assign(enrollments.get(where.id), data)));
stub("enrollment", "delete", async ({ where }) => {
    const row = enrollments.get(where.id);
    enrollments.delete(where.id);
    return row;
});
stub("payment", "findMany", async ({ where }) =>
    payments.filter((p) => p.status === where.status && p.courseId !== null && (!where.OR || where.OR.some((c) => Object.entries(c).every(([k, v]) => (k === "userId" ? p.userId === v : strMatch(p[k], v)))))));

const enrollmentApiRoutes = require("./routes/enrollmentApiRoutes");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        (model === "$" ? prisma : prisma[model])[method] = fn;
    }
});

// ---------------- HTTP ----------------
let base;
let server;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/enrollments", enrollmentApiRoutes);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api/enrollments`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, body } = {}) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}

// ---------------- create + capacity ----------------

test("TC-J10-01: admin enrolls a user by userId; access stays locked; the batch row is locked", async () => {
    locks.length = 0;
    const r = await call("POST", "", { as: ADMIN, body: { userId: TWO, batchId: 10 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.studentEmail, "two@x.test");
    assert.equal(r.body.data.studentName, "Learner Two");
    assert.equal(r.body.data.enrollmentStatus, "ENROLLED");
    assert.equal(r.body.data.courseAccess, false);
    assert.deepEqual(locks, [10]);
});

test("TC-J10-02: a full batch is refused with BATCH_FULL and lists open alternatives", async () => {
    // Java A now holds Lee + Two = 2/2 (the cancelled row does not count).
    const r = await call("POST", "", { as: ADMIN, body: { studentEmail: "new1@x.test", studentName: "New One", batchId: 10 } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "BATCH_FULL");
    assert.deepEqual(r.body.details.alternatives.map((b) => [b.id, b.seatsLeft]), [[11, 1]]);
});

test("TC-J10-03: autoAssign places the student in the next open batch", async () => {
    const r = await call("POST", "", { as: ADMIN, body: { studentEmail: "new1@x.test", studentName: "New One", batchId: 10, autoAssign: true } });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.batchId, 11);
    assert.equal(r.body.movedFromBatchId, 10);
});

test("TC-J10-04: when every batch is full, nobody is over-booked", async () => {
    const r = await call("POST", "", { as: ADMIN, body: { studentEmail: "new2@x.test", studentName: "New Two", batchId: 10, autoAssign: true } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "BATCH_FULL");
    const byCourse = await call("POST", "", { as: ADMIN, body: { studentEmail: "new2@x.test", studentName: "New Two", courseId: 1 } });
    assert.equal(byCourse.body.code, "NO_SEATS");
    for (const id of [10, 11]) {
        const held = [...enrollments.values()].filter((e) => e.batchId === id && e.enrollmentStatus !== "CANCELLED").length;
        assert.ok(held <= batches[id].capacity, `batch ${id} over capacity`);
    }
});

test("TC-J10-05: the same student cannot be enrolled twice in one course (email is case-insensitive)", async () => {
    const r = await call("POST", "", { as: ADMIN, body: { studentEmail: "LEE@x.test", studentName: "Lee", courseId: 3 } });
    assert.equal(r.status, 201);
    const again = await call("POST", "", { as: ADMIN, body: { studentEmail: "lee@X.TEST", studentName: "Lee", batchId: 10 } });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "ALREADY_ENROLLED");
    assert.equal(again.body.details.enrollmentId, leeJava.id);
});

test("TC-J10-06: closed batches, draft courses and missing ids are refused", async () => {
    assert.equal((await call("POST", "", { as: ADMIN, body: { studentEmail: "z@x.test", batchId: 12 } })).body.code, "BATCH_INACTIVE");
    assert.equal((await call("POST", "", { as: ADMIN, body: { studentEmail: "z@x.test", batchId: 20 } })).body.code, "COURSE_NOT_PUBLISHED");
    assert.equal((await call("POST", "", { as: ADMIN, body: { studentEmail: "z@x.test", batchId: 999 } })).status, 404);
    assert.equal((await call("POST", "", { as: ADMIN, body: { userId: 999, batchId: 10 } })).body.code, "USER_NOT_FOUND");
    const mixed = await call("POST", "", { as: ADMIN, body: { studentEmail: "z@x.test", batchId: 30, courseId: 1 } });
    assert.equal(mixed.status, 400);
    assert.equal(mixed.body.field, "batchId");
});

test("TC-J10-07: create validation returns 400 with the field; courseAccess cannot be forged", async () => {
    for (const [body, field] of [
        [{ batchId: 10 }, "studentEmail"],
        [{ studentEmail: "bad", batchId: 10 }, "studentEmail"],
        [{ studentEmail: "a@x.test" }, "batchId"],
        [{ studentEmail: "a@x.test", batchId: -1 }, "batchId"],
    ]) {
        const r = await call("POST", "", { as: ADMIN, body });
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.equal(r.body.field, field);
    }
    const forged = await call("POST", "", { as: ADMIN, body: { studentEmail: "a@x.test", batchId: 10, courseAccess: true } });
    assert.equal(forged.status, 400);
});

test("TC-J10-08: only admins can create, change status or delete", async () => {
    assert.equal((await call("POST", "", { body: { studentEmail: "a@x.test", batchId: 10 } })).status, 401);
    for (const as of [LEE, IRA]) {
        assert.equal((await call("POST", "", { as, body: { studentEmail: "a@x.test", batchId: 10 } })).status, 403);
        assert.equal((await call("PATCH", `/${leeJava.id}/status`, { as, body: { status: "CANCELLED" } })).status, 403);
        assert.equal((await call("DELETE", `/${leeJava.id}`, { as })).status, 403);
    }
});

// ---------------- read ----------------

test("TC-J10-09: staff list everything with filters; pagination only when asked", async () => {
    const all = await call("GET", "", { as: IRA });
    assert.equal(all.status, 200);
    assert.ok(Array.isArray(all.body.data));
    assert.equal(all.body.data.length, enrollments.size);
    const filtered = await call("GET", "?status=cancelled&courseId=1", { as: ADMIN });
    assert.deepEqual(filtered.body.data.map((e) => e.studentEmail), ["gone@x.test"]);
    const paged = await call("GET", "?page=1&limit=2", { as: ADMIN });
    assert.equal(paged.body.data.length, 2);
    assert.equal(paged.body.pagination.total, enrollments.size);
    assert.equal((await call("GET", "?status=PAUSED", { as: ADMIN })).status, 400);
});

test("TC-J10-10: learners only see their own enrollments, even with filters", async () => {
    const r = await call("GET", "?q=gone", { as: LEE });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.length, 0);
    const mine = await call("GET", "", { as: LEE });
    assert.ok(mine.body.data.length >= 1);
    assert.ok(mine.body.data.every((e) => e.studentEmail.toLowerCase() === "lee@x.test"));
    assert.equal((await call("GET", "")).status, 401);
});

test("TC-J10-11: GET /:id shows seats; someone else's enrollment is 404 for a learner", async () => {
    const own = await call("GET", `/${leeJava.id}`, { as: LEE });
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.data.seats, { capacity: 2, taken: 2, left: 0 });
    const twoId = [...enrollments.values()].find((e) => e.studentEmail === "two@x.test").id;
    assert.equal((await call("GET", `/${twoId}`, { as: LEE })).body.code, "ENROLLMENT_NOT_FOUND");
    assert.equal((await call("GET", `/${twoId}`, { as: ADMIN })).status, 200);
    assert.equal((await call("GET", "/abc", { as: ADMIN })).status, 400);
});

test("TC-J10-12: GET /user/:id - self or staff only", async () => {
    const self = await call("GET", `/user/${LEE}`, { as: LEE });
    assert.equal(self.status, 200);
    assert.equal(self.body.data.length, 2); // Java + Python
    assert.equal((await call("GET", `/user/${TWO}`, { as: LEE })).status, 403);
    assert.equal((await call("GET", `/user/${TWO}`, { as: IRA })).body.data.length, 1);
    assert.equal((await call("GET", "/user/999", { as: ADMIN })).body.code, "USER_NOT_FOUND");
});

// ---------------- status ----------------

test("TC-J10-13: status changes follow the allowed transitions", async () => {
    const id = [...enrollments.values()].find((e) => e.studentEmail === "new1@x.test").id;
    const susp = await call("PATCH", `/${id}/status`, { as: ADMIN, body: { status: "suspended" } });
    assert.equal(susp.status, 200);
    assert.equal(susp.body.data.enrollmentStatus, "SUSPENDED");
    const bad = await call("PATCH", `/${id}/status`, { as: ADMIN, body: { status: "COMPLETED" } });
    assert.equal(bad.status, 409);
    assert.equal(bad.body.code, "INVALID_STATUS_CHANGE");
    assert.deepEqual(bad.body.details.allowed, ["ENROLLED", "CANCELLED"]);
    assert.equal((await call("PATCH", `/${id}/status`, { as: ADMIN, body: { status: "SUSPENDED" } })).body.message, "Enrollment is already SUSPENDED");
    assert.equal((await call("PATCH", `/${id}/status`, { as: ADMIN, body: { status: "PAUSED" } })).status, 400);
    assert.equal((await call("PATCH", "/9999/status", { as: ADMIN, body: { status: "CANCELLED" } })).status, 404);
});

test("TC-J10-14: cancelling frees the seat; re-activating needs a free seat", async () => {
    const twoId = [...enrollments.values()].find((e) => e.studentEmail === "two@x.test").id;
    assert.equal((await call("PATCH", `/${twoId}/status`, { as: ADMIN, body: { status: "CANCELLED" } })).status, 200);
    // Java A has a seat again, so someone else takes it.
    const taken = await call("POST", "", { as: ADMIN, body: { studentEmail: "new3@x.test", studentName: "New Three", batchId: 10 } });
    assert.equal(taken.status, 201);
    const back = await call("PATCH", `/${twoId}/status`, { as: ADMIN, body: { status: "ENROLLED" } });
    assert.equal(back.status, 409);
    assert.equal(back.body.code, "BATCH_FULL");
});

// ---------------- delete ----------------

test("TC-J10-15: delete works without history and is refused with history", async () => {
    const fresh = [...enrollments.values()].find((e) => e.studentEmail === "new3@x.test");
    history[leeJava.id] = { lessonProgress: 3 };
    const refused = await call("DELETE", `/${leeJava.id}`, { as: ADMIN });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "ENROLLMENT_HAS_HISTORY");
    assert.equal(refused.body.details.lessonProgress, 3);
    assert.ok(enrollments.has(leeJava.id));
    assert.equal((await call("DELETE", `/${fresh.id}`, { as: ADMIN })).status, 200);
    assert.equal(enrollments.has(fresh.id), false);
    assert.equal((await call("DELETE", `/${fresh.id}`, { as: ADMIN })).status, 404);
});

// ---------------- sync ----------------

test("TC-J10-16: a learner's sync creates the missing paid enrollment with access", async () => {
    const r = await call("POST", "/sync", { as: PIA });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.checked, 1);
    assert.equal(r.body.data.created.length, 0);
    // Python's only batch is full (Lee took it), so it is reported, not over-booked.
    assert.equal(r.body.data.failed[0].code, "NO_SEATS");

    batches[30].capacity = 2;
    const again = await call("POST", "/sync", { as: PIA });
    assert.equal(again.body.data.created.length, 1);
    const row = enrollments.get(again.body.data.created[0].enrollmentId);
    assert.equal(row.courseAccess, true);
    assert.equal(row.studentEmail, "pia@x.test");
    // Running it twice changes nothing.
    const third = await call("POST", "/sync", { as: PIA });
    assert.equal(third.body.data.alreadyOk, 1);
    assert.equal(third.body.data.created.length, 0);
});

test("TC-J10-17: sync unlocks a paid enrollment that was still locked; failed payments are ignored", async () => {
    enrollments.get(leeJava.id).courseAccess = false;
    const r = await call("POST", "/sync", { as: LEE });
    assert.deepEqual(r.body.data.unlocked.map((u) => u.enrollmentId), [leeJava.id]);
    assert.equal(enrollments.get(leeJava.id).courseAccess, true);
    const two = await call("POST", "/sync", { as: TWO });
    assert.equal(two.body.data.checked, 0); // TWO's payment is FAILED
});

test("TC-J10-18: sync leaves enrollments an admin cancelled; only admins sync other users", async () => {
    enrollments.get(leeJava.id).enrollmentStatus = "CANCELLED";
    const r = await call("POST", "/sync", { as: ADMIN, body: { userId: LEE } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.skipped[0].code, "ENROLLMENT_CANCELLED");
    assert.equal((await call("POST", "/sync", { as: LEE, body: { userId: PIA } })).status, 403);
    assert.equal((await call("POST", "/sync", { as: IRA, body: { email: "pia@x.test" } })).status, 403);
    assert.equal((await call("POST", "/sync")).status, 401);
    const all = await call("POST", "/sync", { as: ADMIN });
    assert.equal(all.body.data.checked, 2);
});
