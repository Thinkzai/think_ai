// J17: user management APIs over the real routes and auth middleware. The
// database is an in-memory stub, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j17-users-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";

const prisma = require("./config/database");
const revocation = require("./services/accessTokenRevocation");
const { verifyAccessToken } = require("./config/authConfig");

// Invite emails are recorded instead of sent (patched before the service loads).
const sent = [];
require("./services/notificationService").sendEmail = async (msg) => {
    sent.push(msg);
    return { ok: true };
};

const ADMIN = 1, ADMIN2 = 2, LEE = 4, TWO = 6, HIST = 9;
let users;
let seq;
let audit;
let authTokens;
let cutoffRows;
function reset() {
    seq = 100;
    audit = [];
    sent.length = 0;
    cutoffRows = [];
    revocation._reset();
    const at = (d) => new Date(Date.UTC(2026, 11, d));
    users = new Map(
        [
            { id: ADMIN, name: "Admin A", email: "admin@x.test", role: "Admin", status: "ACTIVE", createdAt: at(1) },
            { id: ADMIN2, name: "Admin B", email: "admin2@x.test", role: "Admin", status: "ACTIVE", createdAt: at(2) },
            { id: LEE, name: "Learner Lee", email: "lee@x.test", role: "Learner", status: "ACTIVE", createdAt: at(3) },
            { id: TWO, name: "Tara Two", email: "two@x.test", role: "TA", status: "INACTIVE", createdAt: at(4) },
            { id: HIST, name: "History Hal", email: "hal@x.test", role: "Learner", status: "ACTIVE", createdAt: at(5) },
        ].map((u) => [u.id, { emailVerifiedAt: null, updatedAt: u.createdAt, password: "x", ...u }])
    );
    authTokens = [
        { id: 1, userId: LEE, type: "REFRESH", familyId: "f1", createdAt: at(10), revokedAt: null, usedAt: null },
        { id: 2, userId: LEE, type: "REFRESH", familyId: "f1", createdAt: at(11), revokedAt: null, usedAt: null },
        { id: 3, userId: LEE, type: "REFRESH", familyId: "f2", createdAt: at(12), revokedAt: null, usedAt: null },
    ];
}

const lower = (v) => String(v ?? "").toLowerCase();
function matchValue(value, cond) {
    if (cond === undefined) return true;
    if (cond === null || typeof cond !== "object") return value === cond;
    if ("equals" in cond) return cond.mode === "insensitive" ? lower(value) === lower(cond.equals) : value === cond.equals;
    if ("contains" in cond) return lower(value).includes(lower(cond.contains));
    if ("in" in cond) return cond.in.map(lower).includes(lower(value));
    if ("not" in cond) return value !== cond.not;
    return true;
}
function matchUser(u, where = {}) {
    return Object.entries(where).every(([k, v]) => {
        if (k === "OR") return v.some((w) => matchUser(u, w));
        if (k === "NOT") return !matchUser(u, v);
        return matchValue(u[k], v);
    });
}
const pick = (u) => (u ? { id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt, updatedAt: u.updatedAt } : null);

const saved = {};
function stub(model, method, fn) {
    const target = model ? prisma[model] : prisma;
    saved[`${model || "$"}.${method}`] = target[method];
    target[method] = fn;
}
stub("user", "findUnique", async ({ where }) => {
    const u = where.id !== undefined ? users.get(where.id) : [...users.values()].find((x) => lower(x.email) === lower(where.email));
    return u ? { ...u } : null;
});
stub("user", "findFirst", async ({ where }) => pick([...users.values()].find((u) => matchUser(u, where))));
stub("user", "findMany", async ({ where = {}, orderBy, skip = 0, take = 1000 }) => {
    let rows = [...users.values()].filter((u) => matchUser(u, where));
    const key = orderBy?.[0] && Object.keys(orderBy[0])[0];
    if (key === "name") rows.sort((a, b) => a.name.localeCompare(b.name));
    else if (key === "createdAt") rows.sort((a, b) => (orderBy[0].createdAt === "asc" ? a.createdAt - b.createdAt : b.createdAt - a.createdAt));
    return rows.slice(skip, skip + take).map(pick);
});
stub("user", "count", async ({ where }) => [...users.values()].filter((u) => matchUser(u, where)).length);
stub("user", "create", async ({ data }) => {
    if ([...users.values()].some((u) => lower(u.email) === lower(data.email))) throw Object.assign(new Error("dup"), { code: "P2002" });
    const u = { id: seq++, status: "ACTIVE", emailVerifiedAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
    users.set(u.id, u);
    return pick(u);
});
stub("user", "update", async ({ where, data }) => pick(Object.assign(users.get(where.id), data, { updatedAt: new Date() })));
stub("user", "delete", async ({ where }) => {
    const u = users.get(where.id);
    users.delete(where.id);
    return u;
});
stub("authToken", "updateMany", async ({ where, data }) => {
    const hit = authTokens.filter((t) => t.userId === where.userId && (!where.type || t.type === where.type) && t.revokedAt === null && t.usedAt === null);
    hit.forEach((t) => Object.assign(t, data));
    return { count: hit.length };
});
stub("authToken", "create", async ({ data }) => (authTokens.push({ id: seq++, createdAt: new Date(), revokedAt: null, usedAt: null, ...data }), data));
stub("authToken", "findMany", async ({ where }) => authTokens.filter((t) => t.userId === where.userId && t.type === where.type).sort((a, b) => a.createdAt - b.createdAt));
stub("revokedAccessToken", "upsert", async ({ create }) => (cutoffRows.push(create), create));
stub("adminAuditLog", "create", async ({ data }) => (audit.push({ id: audit.length + 1, createdAt: new Date(), ...data }), data));
stub("adminAuditLog", "findMany", async ({ where }) => audit.filter((a) => a.targetUserId === where.targetUserId).reverse());
const historyFor = (email) => (lower(email) === "hal@x.test" ? 1 : 0);
stub("enrollment", "count", async ({ where }) => historyFor(where.studentEmail.equals));
stub("enrollment", "findMany", async ({ where }) =>
    historyFor(where.studentEmail.equals) ? [{ id: 50, enrolledAt: new Date(Date.UTC(2026, 11, 15)), enrollmentStatus: "ENROLLED", batch: { name: "Java A", course: { id: 1, title: "Java" } } }] : []);
stub("payment", "count", async () => 0);
stub("payment", "findMany", async ({ where }) => (where.userId === HIST ? [{ id: 7, amount: 49900, currency: "INR", status: "CAPTURED", courseTitle: "Java", createdAt: new Date(Date.UTC(2026, 11, 14)) }] : []));
stub("paymentOrder", "count", async () => 0);
stub("forumDiscussion", "count", async () => 0);
stub("forumDiscussion", "findMany", async () => {
    throw new Error('The table "ForumDiscussion" does not exist');
});
stub("forumComment", "findMany", async () => []);
stub("lessonProgress", "findMany", async ({ where }) =>
    historyFor(where.enrollment.studentEmail.equals) ? [{ lessonId: 3, completedAt: new Date(Date.UTC(2026, 11, 16)), updatedAt: new Date(), lesson: { title: "Loops" } }] : []);
stub("assessmentSubmission", "findMany", async () => []);
stub("certificate", "findMany", async () => []);

const userRoutes = require("./routes/userManagementRoutes");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        (model === "$" ? prisma : prisma[model])[method] = fn;
    }
    revocation._reset();
});

// ---------------- HTTP ----------------
let base;
let server;
test.before(async () => {
    await prisma.$connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const app = express();
    app.use(express.json());
    app.use("/api/v1/users", userRoutes.v1Router);
    app.use("/api/users", userRoutes.sharedRouter);
    const legacy = express.Router();
    legacy.use((req, res) => res.status(200).json({ legacy: true, path: req.path }));
    app.use("/api/users", legacy);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));
test.beforeEach(reset);

// Tokens are dated a few seconds back, like a token issued before an admin change.
const tokenFor = (id, ageSeconds = 5) => jwt.sign({ id, iat: Math.floor(Date.now() / 1000) - ageSeconds }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, token, body, raw, type } = {}) {
    const auth = token || (as ? tokenFor(as) : null);
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": type || "application/json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}

// ---------------- read ----------------

test("TC-J17-01: list with paging, filters and search; admin only", async () => {
    let r = await call("GET", "/api/v1/users?limit=2", { as: ADMIN });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.map((u) => u.id), [HIST, TWO]);
    assert.equal(r.body.meta.total, 5);
    assert.equal(r.body.data[1].status, "inactive");
    r = await call("GET", "/api/v1/users?status=inactive", { as: ADMIN });
    assert.deepEqual(r.body.data.map((u) => u.id), [TWO]);
    r = await call("GET", "/api/v1/users?role=learner&sort=name", { as: ADMIN });
    assert.deepEqual(r.body.data.map((u) => u.name), ["History Hal", "Learner Lee"]);
    assert.equal((await call("GET", "/api/v1/users", { as: LEE })).status, 403);
    assert.equal((await call("GET", "/api/v1/users")).status, 401);
    assert.equal((await call("GET", "/api/v1/users?status=sleeping", { as: ADMIN })).body.field, "status");
});

test("TC-J17-02: search ranks exact email first; non-admins on /api fall through to the old route", async () => {
    let r = await call("GET", "/api/v1/users/search?q=lee@x.test", { as: ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.body.data[0].id, LEE);
    r = await call("GET", "/api/v1/users/search?q=admin", { as: ADMIN });
    assert.deepEqual(r.body.data.map((u) => u.id).sort(), [ADMIN, ADMIN2]);
    assert.equal((await call("GET", "/api/v1/users/search?q=a", { as: ADMIN })).status, 400);
    assert.equal((await call("GET", "/api/v1/users/search?q=lee", { as: LEE })).status, 403);
    r = await call("GET", "/api/users/search?q=lee", { as: LEE });
    assert.equal(r.body.legacy, true, "older forum mention search still answers learners");
    r = await call("GET", "/api/users/search?q=lee", { as: ADMIN });
    assert.equal(r.body.data[0].id, LEE);
});

test("TC-J17-03: get one; bad and unknown ids", async () => {
    assert.equal((await call("GET", `/api/v1/users/${LEE}`, { as: ADMIN })).body.data.email, "lee@x.test");
    assert.equal((await call("GET", "/api/v1/users/999", { as: ADMIN })).body.code, "USER_NOT_FOUND");
    assert.equal((await call("GET", "/api/v1/users/0", { as: ADMIN })).status, 400);
});

// ---------------- create / update ----------------

test("TC-J17-04: create with password; create without password sends an invite; duplicate email is 409", async () => {
    let r = await call("POST", "/api/v1/users", { as: ADMIN, body: { name: "New Nia", email: "NIA@x.test", password: "longpassword1", role: "instructor" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.email, "nia@x.test");
    assert.equal(r.body.data.role, "Instructor");
    assert.equal(r.body.inviteSent, false);
    assert.equal(users.get(r.body.data.id).password.startsWith("$2"), true, "password is hashed");
    assert.equal(r.body.data.password, undefined);
    r = await call("POST", "/api/v1/users", { as: ADMIN, body: { name: "Invited Ivy", email: "ivy@x.test" } });
    assert.equal(r.status, 201);
    assert.equal(r.body.inviteSent, true);
    assert.equal(sent.at(-1).to, "ivy@x.test");
    assert.match(sent.at(-1).text, /reset-password\//);
    r = await call("POST", "/api/v1/users", { as: ADMIN, body: { name: "Dup", email: "lee@x.test" } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "EMAIL_TAKEN");
    assert.deepEqual(audit.map((a) => a.action), ["user.create", "user.create"]);
});

test("TC-J17-05: create validation", async () => {
    for (const body of [{ email: "a@x.test" }, { name: "A", email: "nope" }, { name: "A", email: "a@x.test", password: "short" }, { name: "A", email: "a@x.test", role: "Wizard" }, { name: "A", email: "a@x.test", status: "ACTIVE" }]) {
        assert.equal((await call("POST", "/api/v1/users", { as: ADMIN, body })).status, 400, JSON.stringify(body));
    }
});

test("TC-J17-06: update name/email; a new email needs verifying again; role/status not accepted here", async () => {
    users.get(LEE).emailVerifiedAt = new Date();
    let r = await call("PATCH", `/api/v1/users/${LEE}`, { as: ADMIN, body: { name: "Lee R", email: "lee.r@x.test" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.email, "lee.r@x.test");
    assert.equal(r.body.data.emailVerified, false);
    assert.equal(audit[0].action, "user.update");
    assert.deepEqual(audit[0].details.changes.name, { from: "Learner Lee", to: "Lee R" });
    assert.equal((await call("PATCH", `/api/v1/users/${LEE}`, { as: ADMIN, body: { email: "admin@x.test" } })).status, 409);
    assert.equal((await call("PATCH", `/api/v1/users/${LEE}`, { as: ADMIN, body: { role: "Admin" } })).status, 400);
});

// ---------------- status ----------------

test("TC-J17-07: deactivation ends every session at once; the user's existing token is refused", async () => {
    const leeToken = tokenFor(LEE);
    assert.ok(verifyAccessToken(leeToken));
    const r = await call("PATCH", `/api/v1/users/${LEE}/status`, { as: ADMIN, body: { status: "inactive", reason: "Left the company" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, "inactive");
    assert.equal(r.body.sessionsEnded, 3);
    assert.ok(authTokens.every((t) => t.revokedAt), "refresh tokens revoked");
    assert.throws(() => verifyAccessToken(leeToken), /deactivated/);
    assert.equal((await call("GET", "/api/v1/users", { token: leeToken })).status, 401);
    assert.deepEqual(audit[0].details, { from: "ACTIVE", to: "INACTIVE", reason: "Left the company", sessionsEnded: 3 });
});

test("TC-J17-08: reactivation lets the user sign in again; same status twice is a no-op", async () => {
    await call("PATCH", `/api/v1/users/${LEE}/status`, { as: ADMIN, body: { status: "inactive" } });
    let r = await call("PATCH", `/api/v1/users/${LEE}/status`, { as: ADMIN, body: { status: "ACTIVE" } });
    assert.equal(r.body.changed, true);
    assert.equal(revocation.isUserBlocked(LEE), false);
    const freshSignIn = jwt.sign({ id: LEE, iatMs: Date.now() + 1 }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" }); // login adds iatMs
    assert.ok(verifyAccessToken(freshSignIn), "a token from a fresh sign-in works");
    r = await call("PATCH", `/api/v1/users/${LEE}/status`, { as: ADMIN, body: { status: "active" } });
    assert.equal(r.body.changed, false);
    assert.equal(audit.length, 2);
});

test("TC-J17-09: you cannot deactivate yourself; the last active admin is protected", async () => {
    assert.equal((await call("PATCH", `/api/v1/users/${ADMIN}/status`, { as: ADMIN, body: { status: "inactive" } })).body.code, "CANNOT_CHANGE_SELF");
    // Through the API the acting admin is always another active admin, so this
    // guard is a safety net. Call the service as a SuperAdmin with no row of its own.
    const svc = require("./services/userManagementService");
    users.get(ADMIN2).status = "INACTIVE";
    await assert.rejects(svc.setStatus({ id: 99, role: "SuperAdmin" }, ADMIN, "INACTIVE"), (e) => e.code === "LAST_ADMIN");
    await assert.rejects(svc.setRole({ id: 99, role: "SuperAdmin" }, ADMIN, "Learner"), (e) => e.code === "LAST_ADMIN");
    await assert.rejects(svc.remove({ id: 99, role: "SuperAdmin" }, ADMIN), (e) => e.code === "LAST_ADMIN");
    assert.equal(users.get(ADMIN).status, "ACTIVE");
    // With a second active admin it is allowed.
    users.get(ADMIN2).status = "ACTIVE";
    const r = await call("PATCH", `/api/v1/users/${ADMIN}/status`, { as: ADMIN2, body: { status: "inactive" } });
    assert.equal(r.status, 200);
});

test("TC-J17-09b: only a SuperAdmin can change a SuperAdmin", async () => {
    users.set(50, { id: 50, name: "Root", email: "root@x.test", role: "SuperAdmin", status: "ACTIVE", createdAt: new Date() });
    const r = await call("PATCH", "/api/v1/users/50/role", { as: ADMIN, body: { role: "Learner" } });
    assert.equal(r.status, 403);
    assert.equal(users.get(50).role, "SuperAdmin");
});

test("TC-J17-10: role change - validation, self, and the user's old tokens stop working", async () => {
    const leeToken = tokenFor(LEE);
    let r = await call("PATCH", `/api/v1/users/${LEE}/role`, { as: ADMIN, body: { role: "ta", reason: "Promoted" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.role, "TA");
    assert.equal(r.body.changed, true);
    assert.throws(() => verifyAccessToken(leeToken), /sign in again/);
    assert.ok(verifyAccessToken(tokenFor(LEE, -1)), "a token issued after the change works");
    assert.equal(cutoffRows.at(-1).jti, `user-cutoff:${LEE}`);
    assert.deepEqual(audit.at(-1).details, { from: "Learner", to: "TA", reason: "Promoted" });
    assert.equal((await call("PATCH", `/api/v1/users/${LEE}/role`, { as: ADMIN, body: { role: "Owner" } })).status, 400);
    assert.equal((await call("PATCH", `/api/v1/users/${ADMIN}/role`, { as: ADMIN, body: { role: "Learner" } })).body.code, "CANNOT_CHANGE_SELF");
});

test("TC-J17-10b: a token issued in the same second as the change is judged by its exact time", async () => {
    const sameSecondBefore = jwt.sign({ id: LEE, iatMs: Date.now() - 1 }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
    const legacySameSecond = jwt.sign({ id: LEE }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
    assert.equal((await call("PATCH", `/api/v1/users/${LEE}/role`, { as: ADMIN, body: { role: "TA" } })).status, 200);
    const sameSecondAfter = jwt.sign({ id: LEE, iatMs: Date.now() + 1 }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
    assert.throws(() => verifyAccessToken(sameSecondBefore), /sign in again/, "issued 1 ms before the change");
    assert.throws(() => verifyAccessToken(legacySameSecond), /sign in again/, "no iatMs: same second is refused");
    assert.ok(verifyAccessToken(sameSecondAfter), "issued 1 ms after the change");
});

test("TC-J17-11: a demoted admin loses admin access immediately", async () => {
    const oldToken = tokenFor(ADMIN2);
    assert.equal((await call("GET", "/api/v1/users", { token: oldToken })).status, 200);
    assert.equal((await call("PATCH", `/api/v1/users/${ADMIN2}/role`, { as: ADMIN, body: { role: "Learner" } })).status, 200);
    assert.equal((await call("GET", "/api/v1/users", { token: oldToken })).status, 401, "old token refused");
    assert.equal((await call("GET", "/api/v1/users", { token: tokenFor(ADMIN2, -1) })).status, 403, "new sign-in is a Learner");
});

test("TC-J17-11: the last active admin cannot be demoted or deleted", async () => {
    users.get(ADMIN2).status = "INACTIVE";
    users.set(70, { id: 70, name: "Seventy", email: "70@x.test", role: "Admin", status: "ACTIVE", createdAt: new Date() });
    users.get(ADMIN).status = "INACTIVE"; // only 70 is an active admin now
    const r = await call("PATCH", "/api/v1/users/70/role", { as: 70, body: { role: "Learner" } });
    assert.equal(r.body.code, "CANNOT_CHANGE_SELF");
    users.get(ADMIN).status = "ACTIVE";
    users.get(70).status = "ACTIVE";
    users.get(ADMIN).role = "Admin";
    // ADMIN demotes 70: ADMIN is also active, so allowed. Then 70 (now Learner) can't act.
    assert.equal((await call("PATCH", "/api/v1/users/70/role", { as: ADMIN, body: { role: "Learner" } })).status, 200);
    users.get(70).role = "Admin";
    users.get(ADMIN).status = "INACTIVE";
    // Only 70 active admin; ADMIN2 inactive; nobody else can remove 70 - an inactive admin's token is refused anyway.
    const del = await call("DELETE", "/api/v1/users/70", { as: ADMIN });
    assert.equal(del.status, 401);
});

// ---------------- delete ----------------

test("TC-J17-12: delete a user without history; refuse one with history; refuse self", async () => {
    let r = await call("DELETE", `/api/v1/users/${HIST}`, { as: ADMIN });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "USER_HAS_HISTORY");
    assert.equal(r.body.details.enrollments, 1);
    r = await call("DELETE", `/api/v1/users/${LEE}`, { as: ADMIN });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { id: LEE, deleted: true });
    assert.equal(users.has(LEE), false);
    assert.equal(audit.at(-1).action, "user.delete");
    assert.equal(audit.at(-1).details.email, "lee@x.test");
    assert.equal((await call("DELETE", `/api/v1/users/${ADMIN}`, { as: ADMIN })).body.code, "CANNOT_CHANGE_SELF");
});

// ---------------- CSV import ----------------

const CSV = [
    "email,name,role",
    "asha@x.test,Asha Rao,Learner",
    '"bala@x.test","Bala, K",instructor',
    "lee@x.test,Already Here,Learner",
    "not-an-email,Bad,Learner",
    "boss@x.test,Boss,Admin",
    "asha@x.test,Asha Again,Learner",
    "chen@x.test,,",
    "dev@x.test,Dev,Wizard",
].join("\r\n");

test("TC-J17-13: dry run reports every row and creates nothing", async () => {
    const r = await call("POST", "/api/v1/users/import?dryRun=true", { as: ADMIN, raw: CSV, type: "text/csv" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.summary, { totalRows: 8, created: 0, wouldCreate: 3, skipped: 1, failed: 4, invitesSent: 0, dryRun: true });
    assert.deepEqual(r.body.data.rows.map((x) => [x.line, x.result]), [[2, "would-create"], [3, "would-create"], [4, "skipped"], [5, "failed"], [6, "failed"], [7, "failed"], [8, "would-create"], [9, "failed"]]);
    assert.equal(users.size, 5);
    assert.equal(audit.length, 0);
});

test("TC-J17-14: real import creates users, sends invites, quoted commas work, audit recorded", async () => {
    const r = await call("POST", "/api/v1/users/import", { as: ADMIN, raw: CSV, type: "text/csv" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.summary.created, 3);
    assert.equal(r.body.data.summary.invitesSent, 3);
    const bala = [...users.values()].find((u) => u.email === "bala@x.test");
    assert.equal(bala.name, "Bala, K");
    assert.equal(bala.role, "Instructor");
    assert.equal([...users.values()].find((u) => u.email === "chen@x.test").name, "chen");
    assert.equal(sent.length, 3);
    assert.equal(audit.at(-1).action, "user.import");
    assert.equal(audit.at(-1).details.createdUserIds.length, 3);
    assert.match(r.body.data.rows.find((x) => x.line === 6).reason, /Admins cannot be created/);
});

test("TC-J17-15: JSON import, no invites; bad CSV inputs", async () => {
    const r = await call("POST", "/api/v1/users/import", { as: ADMIN, body: { csv: "Email,Name\nzed@x.test,Zed", sendInvites: false } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.rows[0].inviteSent, false);
    assert.equal(sent.length, 0);
    assert.equal((await call("POST", "/api/v1/users/import", { as: ADMIN, body: { csv: "name\nZed" } })).body.code, "CSV_MISSING_COLUMN");
    assert.equal((await call("POST", "/api/v1/users/import", { as: ADMIN, body: { csv: "email\n" } })).body.code, "CSV_EMPTY");
    assert.equal((await call("POST", "/api/v1/users/import", { as: ADMIN, body: { csv: 'email\n"open@x.test' } })).body.code, "CSV_INVALID");
    const big = "email\n" + Array.from({ length: 1001 }, (_, i) => `u${i}@x.test`).join("\n");
    assert.equal((await call("POST", "/api/v1/users/import", { as: ADMIN, raw: big, type: "text/csv" })).body.code, "CSV_TOO_LARGE");
    assert.equal((await call("POST", "/api/v1/users/import", { as: LEE, raw: CSV, type: "text/csv" })).status, 403);
});

// ---------------- activity ----------------

test("TC-J17-16: activity timeline merges sources, newest first; a missing table is reported, not fatal", async () => {
    await call("PATCH", `/api/v1/users/${HIST}/role`, { as: ADMIN, body: { role: "TA" } });
    authTokens.push({ id: 9, userId: HIST, type: "REFRESH", familyId: "h1", createdAt: new Date(Date.UTC(2026, 11, 13)), revokedAt: null, usedAt: null });
    const r = await call("GET", `/api/v1/users/${HIST}/activity`, { as: ADMIN });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.items.map((e) => e.type), ["admin.role", "lesson.completed", "enrollment.created", "payment", "auth.login", "account.created"]);
    assert.deepEqual(r.body.data.unavailable, ["forum"]);
    assert.equal(r.body.data.summary.counts.payment, 1);
    assert.match(r.body.data.items[0].summary, /Learner to TA/);
    const only = await call("GET", `/api/v1/users/${HIST}/activity?types=payment,login&limit=1`, { as: ADMIN });
    assert.deepEqual(only.body.data.items.map((e) => e.type), ["payment"]);
    assert.equal((await call("GET", `/api/v1/users/${HIST}/activity?types=dance`, { as: ADMIN })).status, 400);
});

test("TC-J17-17: logins are counted once per sign-in session, not per token refresh", async () => {
    const r = await call("GET", `/api/v1/users/${LEE}/activity?types=login`, { as: ADMIN });
    assert.equal(r.body.data.items.length, 2, "family f1 (2 rotations) + family f2");
    assert.equal(new Date(r.body.data.summary.lastLogin).toISOString(), new Date(Date.UTC(2026, 11, 12)).toISOString());
});
