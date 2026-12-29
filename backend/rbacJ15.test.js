// J15: RBAC APIs - matrix, permissions, inheritance, override, history.
// Database stubbed in memory; persistence is switched on as in production.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "j15-rbac-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
process.env.RBAC_SYNC_MS = "60000";

const prisma = require("./config/database");
const revocation = require("./services/accessTokenRevocation");

// ---------------- in-memory prisma ----------------
const db = {
    users: [
        { id: 1, email: "admin@example.com", role: "Admin", status: "ACTIVE", name: "Admin" },
        { id: 2, email: "learner@example.com", role: "Learner", status: "ACTIVE", name: "Learner" },
        { id: 3, email: "admin2@example.com", role: "Admin", status: "ACTIVE", name: "Admin Two" },
    ],
    rbac: [],
    audit: [],
    failLoad: false,
};
const key = (w) => `${w.role}|${w.permission}`;

const saved = {};
function stub(model, method, fn) {
    saved[`${model}.${method}`] = prisma[model][method];
    prisma[model][method] = fn;
}
stub("user", "findUnique", async ({ where }) => db.users.find((u) => u.id === where.id) || null);
stub("rbacSetting", "findMany", async () => {
    if (db.failLoad) throw new Error("database is down");
    return db.rbac.map((r) => ({ ...r }));
});
stub("rbacSetting", "findUnique", async ({ where }) => db.rbac.find((r) => key(r) === key(where.role_permission)) || null);
stub("rbacSetting", "upsert", async ({ where, create, update }) => {
    const row = db.rbac.find((r) => key(r) === key(where.role_permission));
    if (row) return Object.assign(row, update, { updatedAt: new Date() });
    const created = { ...create, createdAt: new Date(), updatedAt: new Date() };
    db.rbac.push(created);
    return created;
});
stub("rbacSetting", "deleteMany", async ({ where }) => {
    const before = db.rbac.length;
    db.rbac = db.rbac.filter((r) => key(r) !== key(where));
    return { count: before - db.rbac.length };
});
stub("adminAuditLog", "create", async ({ data }) => {
    const row = { id: db.audit.length + 1, createdAt: new Date(), ...data };
    db.audit.push(row);
    return row;
});
stub("adminAuditLog", "findMany", async ({ where, take }) =>
    db.audit.filter((a) => where.action.in.includes(a.action)).sort((a, b) => b.id - a.id).slice(0, take));
saved.$transaction = prisma.$transaction;
prisma.$transaction = async (ops) => Promise.all(ops);

const permissionService = require("./services/permissionService");
const requirePermission = require("./middleware/requirePermission");
const { getTokenSecret } = require("./config/authConfig");

test.after(() => {
    for (const [k, fn] of Object.entries(saved)) {
        if (k === "$transaction") prisma.$transaction = fn;
        else {
            const [model, method] = k.split(".");
            prisma[model][method] = fn;
        }
    }
    permissionService.resetForTests();
    revocation._reset();
});

// ---------------- HTTP ----------------
let base;
let server;
test.before(async () => {
    permissionService.resetForTests();
    await permissionService.enablePersistence({ sync: false });
    const app = express();
    app.use(express.json());
    app.use("/api/admin/rbac", require("./routes/adminRbacRoutes"));
    app.use("/api/roles", require("./routes/roleMatrix"));
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, code: err.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const tokenFor = (id) => {
    const u = db.users.find((x) => x.id === id);
    return jwt.sign({ id: u.id, email: u.email, role: u.role, iatMs: Date.now() }, getTokenSecret(), { expiresIn: "1h", jwtid: `t-${id}-${Math.random()}` });
};
const ADMIN = () => tokenFor(1);

async function call(method, path, body, token = ADMIN()) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}

/** Back to defaults between tests (database rows and memory). */
async function resetMatrix() {
    db.rbac = [];
    await permissionService.loadFromDatabase();
}

// ---------------- tests ----------------

test("TC-J15-01: matrix is admin-only and explains every cell", async () => {
    await resetMatrix();
    const r = await call("GET", "/api/admin/rbac/matrix");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.hierarchy, ["Admin", "Instructor", "TA", "Learner"]);
    assert.ok(r.body.roles.includes("Moderator"));
    assert.deepEqual(r.body.matrix.Admin["copilot:access"], { allowed: true, source: "inherited", from: "Learner" });
    assert.deepEqual(r.body.matrix.Learner["delete_courses"], { allowed: false, source: "none" });
    assert.equal(r.body.meta.persisted, true);
    assert.equal((await call("GET", "/api/admin/rbac/matrix", undefined, tokenFor(2))).status, 403);
    assert.equal((await call("GET", "/api/admin/rbac/matrix", undefined, null)).status, 401);
});

test("TC-J15-02: granting a permission is saved, applies at once, and is audit-logged with old and new values", async () => {
    await resetMatrix();
    const r = await call("PATCH", "/api/admin/rbac/permissions", { role: "TA", permission: "edit_courses", granted: true, reason: "TAs maintain content" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.changed, true);
    assert.equal(r.body.before.allowed, false);
    assert.equal(r.body.after.allowed, true);
    assert.equal(permissionService.hasPermission("TA", "edit_courses"), true);
    assert.deepEqual(db.rbac.map(({ role, permission, granted, effect, updatedById }) => ({ role, permission, granted, effect, updatedById })), [
        { role: "TA", permission: "edit_courses", granted: true, effect: null, updatedById: 1 },
    ]);
    const entry = db.audit.at(-1);
    assert.equal(entry.action, "rbac.grant");
    assert.equal(entry.actorId, 1);
    assert.equal(entry.details.reason, "TAs maintain content");
    assert.equal(entry.details.before.allowed, false);
    assert.equal(entry.details.after.allowed, true);
});

test("TC-J15-03: only differences from the defaults are stored; going back to default removes the row", async () => {
    await resetMatrix();
    await call("PATCH", "/api/admin/rbac/permissions", { role: "Instructor", permission: "edit_courses", granted: false });
    assert.equal(db.rbac.length, 1);
    assert.equal(db.rbac[0].granted, false);
    await call("PATCH", "/api/admin/rbac/permissions", { role: "Instructor", permission: "edit_courses", granted: true });
    assert.equal(db.rbac.length, 0, "back to the default: nothing stored");
    assert.equal(permissionService.hasPermission("Instructor", "edit_courses"), true);
});

test("TC-J15-04: an override wins over inheritance for that role only, and can be cleared", async () => {
    await resetMatrix();
    const r = await call("POST", "/api/admin/rbac/override", { role: "Learner", permission: "copilot:access", effect: "deny", reason: "Exam week" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.resolution, { allowed: false, source: "override" });
    assert.equal(permissionService.hasPermission("Learner", "copilot:access"), false);
    assert.equal(permissionService.hasPermission("TA", "copilot:access"), true, "TA still inherits from Learner's direct grant");
    assert.equal(db.rbac[0].effect, "deny");
    assert.equal(db.audit.at(-1).action, "rbac.override");

    const cleared = await call("POST", "/api/admin/rbac/override", { role: "Learner", permission: "copilot:access", effect: null });
    assert.equal(cleared.status, 200);
    assert.equal(permissionService.hasPermission("Learner", "copilot:access"), true);
    assert.equal(db.rbac.length, 0);
});

test("TC-J15-05: changes survive a server restart", async () => {
    await resetMatrix();
    await call("PATCH", "/api/admin/rbac/permissions", { role: "TA", permission: "view_audit_log", granted: true });
    await call("POST", "/api/admin/rbac/override", { role: "Learner", permission: "view_assessments", effect: "deny" });

    permissionService.resetForTests(); // the old behaviour: everything back to defaults
    assert.equal(permissionService.hasPermission("TA", "view_audit_log"), false);
    await permissionService.enablePersistence({ sync: false }); // what server.js does on start
    assert.equal(permissionService.hasPermission("TA", "view_audit_log"), true);
    assert.equal(permissionService.hasPermission("Learner", "view_assessments"), false);
});

test("TC-J15-06: a change made on another server is picked up within the sync interval", async () => {
    await resetMatrix();
    db.rbac.push({ role: "TA", permission: "export_audit_log", granted: true, effect: null, updatedAt: new Date() }); // written by server B
    assert.equal(permissionService.hasPermission("TA", "export_audit_log"), false, "server A has not synced yet");
    process.env.RBAC_SYNC_MS = "1";
    try {
        await new Promise((r) => setTimeout(r, 5));
        const r = await call("GET", "/api/admin/rbac/matrix");
        assert.equal(r.body.matrix.TA.export_audit_log.allowed, true);
    } finally {
        process.env.RBAC_SYNC_MS = "60000";
    }
});

test("TC-J15-07: admins cannot remove their own access to role management", async () => {
    await resetMatrix();
    const revoke = await call("PATCH", "/api/admin/rbac/permissions", { role: "Admin", permission: "assign_roles", granted: false });
    assert.equal(revoke.status, 409);
    assert.equal(revoke.body.code, "RBAC_LOCKOUT");
    const deny = await call("POST", "/api/admin/rbac/override", { role: "Admin", permission: "assign_roles", effect: "deny" });
    assert.equal(deny.status, 409);
    assert.equal(db.rbac.length, 0);
    assert.equal(permissionService.hasPermission("Admin", "assign_roles"), true);
});

test("TC-J15-08: inheritance shows what each role gets, and from whom", async () => {
    await resetMatrix();
    const r = await call("GET", "/api/admin/rbac/inheritance");
    assert.equal(r.status, 200);
    const byRole = Object.fromEntries(r.body.data.roles.map((x) => [x.role, x]));
    assert.deepEqual(byRole.Admin.inheritsFrom, ["Instructor", "TA", "Learner"]);
    assert.deepEqual(byRole.Learner.inheritedBy, ["Admin", "Instructor", "TA"]);
    assert.deepEqual(byRole.Admin.inherited.find((i) => i.permission === "copilot:access"), { permission: "copilot:access", from: "Learner" });
    assert.ok(byRole.Learner.direct.includes("copilot:access"));
    assert.deepEqual(r.body.data.outsideHierarchy, ["Moderator"]);
    assert.equal(byRole.Moderator.level, null);
});

test("TC-J15-09: history lists changes newest first, with who, what and why", async () => {
    await resetMatrix();
    await call("PATCH", "/api/admin/rbac/permissions", { role: "TA", permission: "edit_courses", granted: true, reason: "first" });
    await call("POST", "/api/admin/rbac/override", { role: "TA", permission: "edit_courses", effect: "deny", reason: "second" }, tokenFor(3));
    const r = await call("GET", "/api/admin/rbac/history?limit=2");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.map((h) => [h.reason, h.actorId, h.action]), [
        ["second", 3, "rbac.override"],
        ["first", 1, "rbac.grant"],
    ]);
});

test("TC-J15-10: bad input is refused with clear codes", async () => {
    await resetMatrix();
    assert.equal((await call("PATCH", "/api/admin/rbac/permissions", { role: "Pilot", permission: "edit_courses", granted: true })).status, 404);
    const unknown = await call("PATCH", "/api/admin/rbac/permissions", { role: "TA", permission: "fly", granted: true });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.code, "UNKNOWN_PERMISSION");
    assert.equal((await call("PATCH", "/api/admin/rbac/permissions", { role: "TA", permission: "edit_courses" })).status, 400);
    const effect = await call("POST", "/api/admin/rbac/override", { role: "TA", permission: "edit_courses", effect: "maybe" });
    assert.equal(effect.status, 400);
    assert.equal(effect.body.field, "effect");
    assert.equal((await call("POST", "/api/admin/rbac/override", { role: "TA", permission: "edit_courses" })).status, 400, "effect is required (null clears)");
    assert.equal(db.rbac.length, 0);
});

test("TC-J15-11: permission checks are cached per request", async () => {
    await resetMatrix();
    const original = permissionService.hasPermission;
    let calls = 0;
    permissionService.hasPermission = (...args) => {
        calls++;
        return original(...args);
    };
    try {
        const req = { originalUrl: "/x", lmsUser: { id: 2, role: "Learner" } };
        const res = { status() { return this; }, json() { return this; } };
        let passed = 0;
        requirePermission("copilot:access")(req, res, () => passed++);
        requirePermission("copilot:access")(req, res, () => passed++);
        requirePermission("view_courses")(req, res, () => passed++);
        assert.equal(passed, 3);
        assert.equal(calls, 2, "copilot:access resolved once for the request");
        assert.equal(req.can("copilot:access"), true);
    } finally {
        permissionService.hasPermission = original;
    }
});

test("TC-J15-12: the older /api/roles routes (used by the web and mobile screens) also save and audit", async () => {
    await resetMatrix();
    const r = await call("PATCH", "/api/roles/TA/permissions/delete_courses", { granted: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.granted, true);
    assert.equal(db.rbac[0].granted, true);
    assert.equal(db.audit.at(-1).actorId, 1);
    const o = await call("PUT", "/api/roles/TA/overrides/delete_courses", { effect: "deny" });
    assert.equal(o.status, 200);
    assert.equal(permissionService.hasPermission("TA", "delete_courses"), false);
    const matrix = await call("GET", "/api/roles/matrix");
    assert.equal(matrix.body.overrides.TA.delete_courses, "deny");
    assert.equal((await call("PATCH", "/api/roles/Nobody/permissions/view_courses", { granted: true })).status, 404);
});

test("TC-J15-13: setting the same value again changes nothing and writes no audit entry", async () => {
    await resetMatrix();
    const before = db.audit.length;
    const r = await call("PATCH", "/api/admin/rbac/permissions", { role: "Learner", permission: "view_courses", granted: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.changed, false);
    assert.equal(db.audit.length, before);
    assert.equal(db.rbac.length, 0);
});

test("TC-J15-14: if the database is down, the last known matrix keeps working", async () => {
    await resetMatrix();
    await call("POST", "/api/admin/rbac/override", { role: "Learner", permission: "copilot:access", effect: "deny" });
    db.failLoad = true;
    try {
        assert.equal(await permissionService.loadFromDatabase(), false);
        assert.equal(permissionService.hasPermission("Learner", "copilot:access"), false, "kept, not reset to defaults");
        const r = await call("GET", "/api/admin/rbac/matrix");
        assert.equal(r.status, 200);
    } finally {
        db.failLoad = false;
    }
});
