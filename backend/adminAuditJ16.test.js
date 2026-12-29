// J16: admin audit log - automatic capture of Admin changes, list with filters,
// search and CSV/JSON export, over the real middleware and routes. The database
// is an in-memory fake, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j16-audit-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";

// ---------------- in-memory tables ----------------
const db = {
    user: [
        { id: 1, name: "Asha Admin", email: "asha.admin@x.test", role: "Admin", status: "ACTIVE" },
        { id: 2, name: "Ira Instructor", email: "ira@x.test", role: "Instructor", status: "ACTIVE" },
        { id: 3, name: "Lee Learner", email: "lee@x.test", role: "Learner", status: "ACTIVE" },
        { id: 4, name: "Mo Moderator", email: "mo@x.test", role: "Moderator", status: "ACTIVE" },
        { id: 5, name: "Ravi Admin", email: "ravi.admin@x.test", role: "Admin", status: "ACTIVE" },
    ],
    adminAuditLog: [],
};
let nextId = 1;

const isObj = (v) => v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v);
const val = (v) => (v instanceof Date ? v.getTime() : v);
function matchValue(actual, cond) {
    if (!isObj(cond)) return val(actual) === val(cond);
    const insensitive = cond.mode === "insensitive";
    const norm = (x) => (insensitive ? String(x ?? "").toLowerCase() : x);
    return Object.entries(cond).every(([op, v]) => {
        if (op === "mode") return true;
        if (op === "in") return v.map(val).includes(val(actual));
        if (op === "equals") return actual != null && norm(actual) === norm(v);
        if (op === "contains") return actual != null && norm(actual).includes(norm(v));
        if (op === "startsWith") return actual != null && String(actual).startsWith(v);
        if (op === "gte") return actual != null && val(actual) >= val(v);
        if (op === "lte") return actual != null && val(actual) <= val(v);
        if (op === "lt") return actual != null && val(actual) < val(v);
        throw new Error(`fake prisma: unsupported operator ${op}`);
    });
}
function match(row, where = {}) {
    return Object.entries(where).every(([key, cond]) => {
        if (key === "AND") return cond.every((w) => match(row, w));
        if (key === "OR") return cond.some((w) => match(row, w));
        return matchValue(row[key], cond);
    });
}
const sortRows = (rows) => rows.sort((a, b) => val(b.createdAt) - val(a.createdAt) || b.id - a.id);
const fake = {
    user: {
        findUnique: async ({ where }) => db.user.find((u) => u.id === where.id) || null,
        findMany: async ({ where = {} } = {}) => db.user.filter((u) => match(u, where)).map((u) => ({ ...u })),
    },
    adminAuditLog: {
        create: async ({ data }) => {
            const row = { id: nextId++, createdAt: new Date(), actorId: null, targetUserId: null, details: null, actorEmail: null, actorRole: null, method: null, path: null, target: null, statusCode: null, ip: null, ...data };
            db.adminAuditLog.push(row);
            return { ...row };
        },
        findMany: async ({ where = {}, skip = 0, take = 1000 } = {}) => sortRows(db.adminAuditLog.filter((r) => match(r, where))).slice(skip, skip + take).map((r) => ({ ...r })),
        count: async ({ where = {} } = {}) => db.adminAuditLog.filter((r) => match(r, where)).length,
        groupBy: async () => {
            const counts = new Map();
            for (const r of db.adminAuditLog) counts.set(r.action, (counts.get(r.action) || 0) + 1);
            return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([action, n]) => ({ action, _count: { _all: n } }));
        },
    },
    // SELECT "id" FROM "AdminAuditLog" WHERE "details"::text ILIKE $1
    $queryRaw: async (_strings, like) => {
        const needle = String(like).slice(1, -1).replace(/\\([\\%_])/g, "$1").toLowerCase();
        return db.adminAuditLog.filter((r) => JSON.stringify(r.details || {}).toLowerCase().includes(needle)).map((r) => ({ id: r.id }));
    },
};
require.cache[path.join(__dirname, "config", "database.js")] = { id: "db", filename: "db", loaded: true, exports: fake };

const audit = require("./services/adminAuditService");
const capture = require("./middleware/adminAuditCapture");
const auditRoutes = require("./routes/adminAuditLogRoutes");
const { authenticateToken } = require("./middleware/lmsLegacyAccess");

// ---------------- app: capture + a few stand-in admin routes ----------------
let server;
let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api", capture);
    app.use("/api/admin/audit-logs", auditRoutes);
    app.post("/api/courses", authenticateToken, (req, res) => res.status(201).json({ id: 10 }));
    app.put("/api/courses/:id", authenticateToken, (req, res) => res.json({ ok: true }));
    app.patch("/api/v1/courses/:id/publish", authenticateToken, (req, res) => res.json({ ok: true }));
    app.delete("/api/batches/:id", authenticateToken, (req, res) => res.status(404).json({ code: "NOT_FOUND" }));
    app.patch("/api/admin/users/:id/status", authenticateToken, (req, res) => res.json({ ok: true }));
    app.get("/api/courses", authenticateToken, (req, res) => res.json([]));
    app.post("/api/public/contact", (req, res) => res.json({ ok: true }));
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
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
const settle = () => new Promise((r) => setTimeout(r, 30));
const captured = () => db.adminAuditLog.filter((r) => r.method);

// ---------------- tests ----------------
test("TC-J16-01: action names come from the request", () => {
    assert.deepEqual(audit.describe("POST", "/api/courses"), { action: "courses.create", target: null });
    assert.deepEqual(audit.describe("PUT", "/api/courses/12"), { action: "courses.update", target: "courses/12" });
    assert.deepEqual(audit.describe("DELETE", "/api/admin/coding-questions/7"), { action: "coding-questions.delete", target: "coding-questions/7" });
    assert.deepEqual(audit.describe("PATCH", "/api/v1/sessions/6f1c2a9e-1b2c-4d5e-8f90-123456789abc/start?x=1"),
        { action: "sessions.start", target: "sessions/6f1c2a9e-1b2c-4d5e-8f90-123456789abc" });
});

test("TC-J16-02: secrets are redacted and bodies kept small", () => {
    const out = audit.redact({ title: "Java", password: "p@ss", nested: { apiKey: "k", refreshToken: "t", ok: 1 }, long: "x".repeat(500) });
    assert.equal(out.title, "Java");
    assert.equal(out.password, "[redacted]");
    assert.equal(out.nested.apiKey, "[redacted]");
    assert.equal(out.nested.refreshToken, "[redacted]");
    assert.equal(out.nested.ok, 1);
    assert.ok(out.long.length <= 201);
});

test("TC-J16-03: every Admin change is captured with who, what, result and IP", async () => {
    await call("POST", "/api/courses", 1, { title: "Rust Basics", password: "should-not-be-stored" });
    await call("PUT", "/api/courses/10", 1, { title: "Rust Basics 2" });
    await call("PATCH", "/api/v1/courses/10/publish", 5, {});
    await call("DELETE", "/api/batches/99", 1);
    await settle();
    const rows = captured();
    assert.deepEqual(rows.map((r) => [r.action, r.statusCode]), [["courses.create", 201], ["courses.update", 200], ["courses.publish", 200], ["batches.delete", 404]]);
    const first = rows[0];
    assert.equal(first.actorId, 1);
    assert.equal(first.actorEmail, "asha.admin@x.test");
    assert.equal(first.actorRole, "Admin");
    assert.equal(first.method, "POST");
    assert.equal(first.path, "/api/courses");
    assert.ok(first.ip);
    assert.equal(first.details.body.title, "Rust Basics");
    assert.equal(first.details.body.password, "[redacted]");
    assert.ok(!JSON.stringify(db.adminAuditLog).includes("should-not-be-stored"));
});

test("TC-J16-04: reads, non-admins, anonymous calls and routes with their own audit are not captured", async () => {
    const before = captured().length;
    await call("GET", "/api/courses", 1);
    await call("PUT", "/api/courses/10", 2, { title: "Instructor edit" });
    await call("PUT", "/api/courses/10", 3, { title: "Learner try" });
    await call("POST", "/api/public/contact", null, { msg: "hi" });
    await call("PATCH", "/api/admin/users/3/status", 1, { status: "INACTIVE" });
    await settle();
    assert.equal(captured().length, before);
});

test("TC-J16-05: GET /api/admin/audit-logs needs view_audit_log", async () => {
    assert.equal((await call("GET", "/api/admin/audit-logs", null)).status, 401);
    const learner = await call("GET", "/api/admin/audit-logs", 3);
    assert.equal(learner.status, 403);
    assert.equal(learner.json.code, "PERMISSION_DENIED");
    assert.equal((await call("GET", "/api/admin/audit-logs", 2)).status, 403, "instructors cannot read the audit log");
    assert.equal((await call("GET", "/api/admin/audit-logs", 4)).status, 200, "moderators can read it");
});

test("TC-J16-06: list shows newest first with actor names and pages", async () => {
    // A feature event (written by e.g. user management) shows next to captured requests.
    db.adminAuditLog.push({ id: nextId++, createdAt: new Date(), actorId: 1, action: "user.status", targetUserId: 3, details: { from: "ACTIVE", to: "INACTIVE" }, method: null, path: null, target: null, statusCode: null, ip: null, actorEmail: null, actorRole: null });
    const res = await call("GET", "/api/admin/audit-logs?limit=2", 1);
    assert.equal(res.status, 200);
    assert.equal(res.json.data.length, 2);
    assert.equal(res.json.pagination.total, 5);
    assert.equal(res.json.pagination.totalPages, 3);
    const event = res.json.data[0];
    assert.equal(event.action, "user.status");
    assert.equal(event.kind, "event");
    assert.equal(event.actor.name, "Asha Admin");
    assert.equal(event.actor.role, "Admin", "role taken from the user when the row has none");
    assert.deepEqual(event.targetUser, { id: 3, name: "Lee Learner", email: "lee@x.test" });
    const page3 = await call("GET", "/api/admin/audit-logs?limit=2&page=3", 1);
    assert.equal(page3.json.data[0].action, "courses.create");
    assert.equal(page3.json.data[0].kind, "request");
    assert.equal(page3.json.data[0].outcome, "success");
});

test("TC-J16-07: filters - date, actor, action (list and prefix), outcome", async () => {
    const old = db.adminAuditLog.find((r) => r.action === "courses.create");
    old.createdAt = new Date("2026-11-15T10:00:00Z");
    const q = async (qs) => (await call("GET", `/api/admin/audit-logs?${qs}`, 1)).json;

    assert.deepEqual((await q("from=2026-11-01&to=2026-11-30")).data.map((r) => r.action), ["courses.create"]);
    assert.equal((await q("to=2026-11-15")).data.length, 1, "a date-only 'to' includes that whole day");
    assert.deepEqual((await q("actor=ravi")).data.map((r) => r.action), ["courses.publish"]);
    assert.deepEqual((await q("actorId=5")).data.map((r) => r.action), ["courses.publish"]);
    assert.deepEqual((await q("action=courses.*")).data.map((r) => r.action).sort(), ["courses.create", "courses.publish", "courses.update"]);
    assert.deepEqual((await q("action=batches.delete,user.status")).data.map((r) => r.action).sort(), ["batches.delete", "user.status"]);
    assert.deepEqual((await q("outcome=failed")).data.map((r) => r.action), ["batches.delete"]);
    assert.deepEqual((await q("targetUserId=3")).data.map((r) => r.action), ["user.status"]);

    for (const bad of ["from=yesterday", "from=2026-12-10&to=2026-12-01", "page=0", "outcome=maybe", "actorId=x"]) {
        const res = await call("GET", `/api/admin/audit-logs?${bad}`, 1);
        assert.equal(res.status, 400, bad);
        assert.equal(res.json.code, "VALIDATION_ERROR");
    }
    assert.equal((await q("limit=500")).pagination.limit, 100, "page size is capped at 100");
});

test("TC-J16-08: search finds text in action, actor, path, target and details", async () => {
    const s = async (text) => (await call("GET", `/api/admin/audit-logs/search?q=${encodeURIComponent(text)}`, 1)).json;
    assert.deepEqual((await s("Rust Basics 2")).data.map((r) => r.action), ["courses.update"], "text inside the request body");
    assert.deepEqual((await s("publish")).data.map((r) => r.action), ["courses.publish"]);
    assert.deepEqual((await s("batches/99")).data.map((r) => r.action), ["batches.delete"]);
    assert.ok((await s("Lee Learner")).data.some((r) => r.action === "user.status"), "target user's name");
    assert.equal((await s("ravi.admin")).data.length, 1, "actor email");
    assert.equal((await s("100%")).data.length, 0, "% is matched literally");
    const short = await call("GET", "/api/admin/audit-logs/search?q=a", 1);
    assert.equal(short.status, 400);
    assert.equal(short.json.field, "q");
    assert.equal((await call("GET", "/api/admin/audit-logs/search?q=Rust", 3)).status, 403);
});

test("TC-J16-09: CSV export - all filters, formula-safe, and the export is itself audited", async () => {
    await call("POST", "/api/courses", 1, { title: "=HYPERLINK(\"http://evil\")" });
    await settle();
    const res = await call("GET", "/api/admin/audit-logs/export?format=csv&action=courses.*", 1);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/csv/);
    assert.match(res.headers.get("content-disposition"), /attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.csv"/);
    assert.equal(res.headers.get("x-audit-truncated"), "false");
    const lines = res.text.trim().split("\r\n");
    assert.ok(lines[0].startsWith("ID,Time (UTC),Actor,Actor email,Actor role,Action"));
    assert.equal(lines.length, 1 + 4, "header + the 4 course rows");
    assert.ok(!/,=HYPERLINK/.test(res.text), "no cell starts with a formula");
    const exportRow = db.adminAuditLog.at(-1);
    assert.equal(exportRow.action, "audit.export");
    assert.equal(exportRow.actorId, 1);
    assert.deepEqual({ format: exportRow.details.format, rows: exportRow.details.rows }, { format: "csv", rows: 4 });
});

test("TC-J16-10: JSON export and export permission", async () => {
    const res = await call("GET", "/api/admin/audit-logs/export?format=json&outcome=failed", 1);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /application\/json/);
    assert.equal(res.json.total, 1);
    assert.equal(res.json.items[0].action, "batches.delete");
    assert.equal(res.json.truncated, false);
    assert.equal((await call("GET", "/api/admin/audit-logs/export?format=xml", 1)).status, 400);
    assert.equal((await call("GET", "/api/admin/audit-logs/export", 4)).status, 403, "moderators can view but not export");
    assert.equal((await call("GET", "/api/admin/audit-logs/export", 3)).status, 403);
});

test("TC-J16-11: actions list for the filter", async () => {
    const res = await call("GET", "/api/admin/audit-logs/actions", 1);
    assert.equal(res.status, 200);
    const names = res.json.data.map((a) => a.action);
    assert.ok(names.includes("courses.update") && names.includes("audit.export"));
    assert.deepEqual(names, [...names].sort());
});

test("TC-J16-12: a failing audit write never breaks the request", async () => {
    const original = fake.adminAuditLog.create;
    fake.adminAuditLog.create = async () => { throw new Error("db down"); };
    const errors = [];
    const originalError = console.error;
    console.error = (...args) => errors.push(args.join(" "));
    try {
        const res = await call("PUT", "/api/courses/10", 1, { title: "still works" });
        await settle();
        assert.equal(res.status, 200);
        assert.ok(errors.some((e) => e.includes("could not record admin action")));
    } finally {
        fake.adminAuditLog.create = original;
        console.error = originalError;
    }
});

test("TC-J16-13: the capture is mounted before every route and the API is mounted", () => {
    const fs = require("node:fs");
    const app = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
    const captureAt = app.indexOf('require("./middleware/adminAuditCapture")');
    assert.ok(captureAt > 0);
    assert.ok(captureAt < app.indexOf("installLms(app)"), "before the LMS routes");
    assert.ok(captureAt < app.indexOf('app.use("/api/admin"'), "before the admin routes");
    assert.ok(app.includes('app.use("/api/admin/audit-logs", require("./routes/adminAuditLogRoutes"))'));
});
