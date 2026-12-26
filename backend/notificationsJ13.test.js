// J13: notification APIs over the real routes and auth middleware. The database
// is an in-memory stub, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const { once } = require("node:events");
const { Server } = require("socket.io");
const { io: connectSocket } = require("socket.io-client");
const { initNotificationSocket } = require("./sockets/notifications");

process.env.ACCESS_TOKEN_SECRET ||= "j13-notification-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";

const prisma = require("./config/database");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
};
const ADMIN = 1, LEE = 4, TWO = 6;

let nextId = 1;
let rows = [];
const prefs = new Map();
function seed() {
    nextId = 1;
    rows = [];
    prefs.clear();
    const t = Date.parse("2026-12-22T10:00:00Z");
    const add = (userId, category, title, minutes, read = false) =>
        rows.push({ id: nextId++, userId, category, type: "test", title, message: `${title} message`, link: null, data: null, readAt: read ? new Date(t) : null, createdAt: new Date(t + minutes * 60000) });
    add(LEE, "courseUpdates", "Lee old", 1, true);
    add(LEE, "paymentAlerts", "Lee pay", 2);
    add(LEE, "courseUpdates", "Lee course", 3);
    add(LEE, "liveSessions", "Lee live", 4);
    add(TWO, "courseUpdates", "Two course", 5);
}

const match = (r, where = {}) =>
    (where.id === undefined || r.id === where.id) &&
    (where.userId === undefined || r.userId === where.userId) &&
    (where.category === undefined || r.category === where.category) &&
    (!("readAt" in where) || (where.readAt === null ? r.readAt === null : true));

const saved = {};
function stub(model, method, fn) {
    saved[`${model}.${method}`] = prisma[model][method];
    prisma[model][method] = fn;
}
stub("user", "findUnique", async ({ where }) => users[where.id] || null);
stub("userNotification", "findMany", async ({ where, skip = 0, take = 20 }) =>
    rows.filter((r) => match(r, where)).sort((a, b) => b.createdAt - a.createdAt || b.id - a.id).slice(skip, skip + take).map((r) => ({ ...r })));
stub("userNotification", "count", async ({ where }) => rows.filter((r) => match(r, where)).length);
stub("userNotification", "findFirst", async ({ where }) => {
    const r = rows.find((x) => match(x, where));
    return r ? { ...r } : null;
});
stub("userNotification", "update", async ({ where, data }) => ({ ...Object.assign(rows.find((r) => r.id === where.id), data) }));
stub("userNotification", "updateMany", async ({ where, data }) => {
    const hit = rows.filter((r) => match(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
});
stub("userNotification", "create", async ({ data }) => {
    const r = { id: nextId++, readAt: null, createdAt: new Date(), link: null, data: null, ...data };
    rows.push(r);
    return { ...r };
});
stub("userNotificationPreference", "findUnique", async ({ where }) => (prefs.has(where.userId) ? { ...prefs.get(where.userId) } : null));
stub("userNotificationPreference", "upsert", async ({ where, create, update }) => {
    const row = prefs.has(where.userId) ? { ...prefs.get(where.userId), ...update } : { ...create };
    row.updatedAt = new Date();
    prefs.set(where.userId, row);
    return { ...row };
});

const notificationApi = require("./routes/notificationApiRoutes");
const svc = require("./services/notificationApiService");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        prisma[model][method] = fn;
    }
});

// ---------------- HTTP ----------------
let base;
let server;
let notificationIo;
test.before(async () => {
    // Let config/database finish its "Prisma Connected" log before test output.
    await prisma.$connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const app = express();
    app.use(express.json());
    app.use("/api/v1/notifications", notificationApi.v1Router);
    app.use("/api/notifications", notificationApi.sharedRouter);
    app.use("/api/users", notificationApi.usersRouter);
    // Stand-ins for the older forum/demo routers that share these prefixes.
    const legacy = express.Router();
    legacy.use((req, res) => res.status(200).json({ legacy: true, path: req.path }));
    app.use("/api/notifications", legacy);
    app.use("/api/users", legacy);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    notificationIo = new Server(server);
    initNotificationSocket(notificationIo);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    await new Promise((resolve) => notificationIo.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
});
test.beforeEach(seed);

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, body, headers = {} } = {}) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}

test("notification flow delivers to the correct account and read status is reflected by HTTP", async () => {
    const first = connectSocket(`${base}/notifications`, { auth: { token: tokenFor(LEE) }, transports: ["websocket"] });
    const other = connectSocket(`${base}/notifications`, { auth: { token: tokenFor(TWO) }, transports: ["websocket"] });
    try {
        await Promise.all([once(first, "connect"), once(other, "connect")]);
        let wrongRecipient = false;
        other.on("notification:new", () => { wrongRecipient = true; });
        const incoming = once(first, "notification:new");
        const created = await svc.notify(LEE, { category: "forumReplies", title: "Reply", message: "A new reply" });
        const [event] = await incoming;
        assert.equal(event.id, created.notification.id);
        assert.equal(event.message, "A new reply");
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(wrongRecipient, false);
        let response = await call("GET", "/api/v1/notifications/unread-count", { as: LEE });
        assert.equal(response.body.data.unreadCount, 4);
        response = await call("PATCH", `/api/v1/notifications/${event.id}/read`, { as: LEE });
        assert.equal(response.body.data.read, true);
        response = await call("GET", "/api/v1/notifications/unread-count", { as: LEE });
        assert.equal(response.body.data.unreadCount, 3);
        await call("PATCH", `/api/users/${LEE}/notification-preferences`, { as: LEE, body: { categories: { forumReplies: false } } });
        assert.equal((await svc.notify(LEE, { category: "forumReplies", title: "Reply", message: "Blocked by preference" })).skipped, "CATEGORY_DISABLED");
    } finally {
        first.disconnect();
        other.disconnect();
    }
});

// ---------------- list / count ----------------

test("TC-J13-01: list returns only my notifications, newest first, with paging and unread count", async () => {
    const r = await call("GET", "/api/v1/notifications", { as: LEE });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Array.isArray(r.body.data));
    assert.deepEqual(r.body.data.map((n) => n.title), ["Lee live", "Lee course", "Lee pay", "Lee old"]);
    assert.equal(r.body.data[0].read, false);
    assert.equal(r.body.data[3].read, true);
    assert.deepEqual(r.body.meta, { page: 1, limit: 20, total: 4, totalPages: 1, unreadCount: 3 });
});

test("TC-J13-02: unreadOnly, category and limit/page filters", async () => {
    let r = await call("GET", "/api/v1/notifications?unreadOnly=true", { as: LEE });
    assert.equal(r.body.data.length, 3);
    r = await call("GET", "/api/v1/notifications?category=courseUpdates", { as: LEE });
    assert.deepEqual(r.body.data.map((n) => n.title), ["Lee course", "Lee old"]);
    r = await call("GET", "/api/v1/notifications?limit=2&page=2", { as: LEE });
    assert.deepEqual(r.body.data.map((n) => n.title), ["Lee pay", "Lee old"]);
    assert.equal(r.body.meta.totalPages, 2);
});

test("TC-J13-03: bad query values are rejected with a clear field", async () => {
    let r = await call("GET", "/api/v1/notifications?limit=500", { as: LEE });
    assert.equal(r.status, 400);
    assert.equal(r.body.field, "limit");
    r = await call("GET", "/api/v1/notifications?category=spam", { as: LEE });
    assert.equal(r.status, 400);
    assert.equal(r.body.field, "category");
});

test("TC-J13-04: a ?userId= in the query cannot read someone else's notifications", async () => {
    const r = await call("GET", `/api/v1/notifications?userId=${TWO}`, { as: LEE });
    assert.equal(r.status, 200);
    assert.ok(r.body.data.every((n) => n.title.startsWith("Lee")));
});

test("TC-J13-05: unread-count", async () => {
    const r = await call("GET", "/api/v1/notifications/unread-count", { as: LEE });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { unreadCount: 3 });
});

test("TC-J13-06: /api/v1 requires sign-in", async () => {
    for (const [m, p] of [["GET", "/api/v1/notifications"], ["GET", "/api/v1/notifications/unread-count"], ["PATCH", "/api/v1/notifications/read-all"], ["PATCH", "/api/v1/notifications/2/read"]]) {
        const r = await call(m, p);
        assert.equal(r.status, 401, `${m} ${p}`);
    }
});

// ---------------- mark read ----------------

test("TC-J13-07: mark one read; returns the new unread count; repeating is safe", async () => {
    let r = await call("PATCH", "/api/v1/notifications/2/read", { as: LEE });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.read, true);
    assert.ok(r.body.data.readAt);
    assert.equal(r.body.meta.unreadCount, 2);
    const firstReadAt = r.body.data.readAt;
    r = await call("PATCH", "/api/v1/notifications/2/read", { as: LEE });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.readAt, firstReadAt);
    assert.equal(r.body.meta.unreadCount, 2);
});

test("TC-J13-08: someone else's notification is a 404 and stays unread", async () => {
    const r = await call("PATCH", "/api/v1/notifications/5/read", { as: LEE });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, "NOTIFICATION_NOT_FOUND");
    assert.equal(rows.find((n) => n.id === 5).readAt, null);
});

test("TC-J13-09: invalid id is a 400", async () => {
    const r = await call("PATCH", "/api/v1/notifications/abc/read", { as: LEE });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "VALIDATION_ERROR");
});

test("TC-J13-10: read-all marks only my unread rows; optional category", async () => {
    let r = await call("PATCH", "/api/v1/notifications/read-all", { as: LEE, body: { category: "courseUpdates" } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { marked: 1, unreadCount: 2 });
    r = await call("PATCH", "/api/v1/notifications/read-all", { as: LEE });
    assert.deepEqual(r.body.data, { marked: 2, unreadCount: 0 });
    assert.equal(rows.find((n) => n.userId === TWO).readAt, null);
});

// ---------------- shared /api prefix ----------------

test("TC-J13-11: /api/notifications without a token falls through to the older forum router", async () => {
    let r = await call("GET", "/api/notifications?userId=u1");
    assert.equal(r.body.legacy, true);
    r = await call("PATCH", "/api/notifications/n1/read", { as: LEE });
    assert.equal(r.body.legacy, true, "forum ids like n1 stay with the forum router");
    r = await call("GET", "/api/notifications/preferences/4", { as: LEE });
    assert.equal(r.body.legacy, true, "older preference route is untouched");
});

test("TC-J13-12: /api/notifications with a token is served by J13", async () => {
    const r = await call("GET", "/api/notifications/unread-count", { as: LEE });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.unreadCount, 3);
});

// ---------------- preferences ----------------

test("TC-J13-13: preferences default when nothing is saved", async () => {
    const r = await call("GET", `/api/users/${LEE}/notification-preferences`, { as: LEE });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.isDefault, true);
    assert.equal(r.body.data.inAppEnabled, true);
    assert.equal(r.body.data.smsEnabled, false);
    assert.equal(r.body.data.categories.paymentAlerts, true);
});

test("TC-J13-14: partial PATCH changes only what is sent and merges categories", async () => {
    let r = await call("PATCH", `/api/users/${LEE}/notification-preferences`, { as: LEE, body: { emailEnabled: false, categories: { forumReplies: false } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.emailEnabled, false);
    assert.equal(r.body.data.pushEnabled, true);
    assert.equal(r.body.data.categories.forumReplies, false);
    assert.equal(r.body.data.categories.courseUpdates, true);
    r = await call("PATCH", `/api/users/${LEE}/notification-preferences`, { as: LEE, body: { categories: { courseUpdates: false } } });
    assert.equal(r.body.data.categories.forumReplies, false, "earlier change kept");
    assert.equal(r.body.data.categories.courseUpdates, false);
    assert.equal(r.body.data.emailEnabled, false);
    r = await call("GET", `/api/users/${LEE}/notification-preferences`, { as: LEE });
    assert.equal(r.body.data.isDefault, false);
});

test("TC-J13-15: invalid preference bodies are rejected", async () => {
    for (const body of [{}, { emailEnabled: "yes" }, { categories: { spam: true } }, { categories: {} }, { theme: "dark" }]) {
        const r = await call("PATCH", `/api/users/${LEE}/notification-preferences`, { as: LEE, body });
        assert.equal(r.status, 400, JSON.stringify(body));
    }
});

test("TC-J13-16: learners cannot read or change someone else's preferences; admins can", async () => {
    let r = await call("GET", `/api/users/${TWO}/notification-preferences`, { as: LEE });
    assert.equal(r.status, 403);
    r = await call("PATCH", `/api/users/${TWO}/notification-preferences`, { as: LEE, body: { smsEnabled: true } });
    assert.equal(r.status, 403);
    assert.equal(prefs.has(TWO), false);
    r = await call("PATCH", `/api/users/${TWO}/notification-preferences`, { as: ADMIN, body: { smsEnabled: true } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.smsEnabled, true);
    r = await call("GET", "/api/users/999/notification-preferences", { as: ADMIN });
    assert.equal(r.status, 404);
});

test("TC-J13-17: preferences need sign-in; forum ids fall through", async () => {
    let r = await call("GET", `/api/users/${LEE}/notification-preferences`);
    assert.equal(r.status, 401);
    r = await call("GET", "/api/users/u1/notification-preferences");
    assert.equal(r.body.legacy, true);
});

// ---------------- notify() ----------------

test("TC-J13-18: notify() respects in-app and category preferences and never throws", async () => {
    let out = await svc.notify(LEE, { category: "paymentAlerts", title: "Paid", message: "ok" });
    assert.ok(out.notification);
    assert.equal(out.notification.read, false);
    await svc.updatePreferences(users[LEE], LEE, { categories: { paymentAlerts: false } });
    out = await svc.notify(LEE, { category: "paymentAlerts", title: "Paid", message: "ok" });
    assert.equal(out.skipped, "CATEGORY_DISABLED");
    await svc.updatePreferences(users[LEE], LEE, { inAppEnabled: false });
    out = await svc.notify(LEE, { category: "courseUpdates", title: "x", message: "y" });
    assert.equal(out.skipped, "IN_APP_DISABLED");
    assert.equal((await svc.notify(LEE, { category: "nope", title: "x", message: "y" })).skipped, "UNKNOWN_CATEGORY");
    assert.equal((await svc.notify("abc", { title: "x", message: "y" })).skipped, "INVALID_INPUT");
    const original = prisma.userNotificationPreference.findUnique;
    prisma.userNotificationPreference.findUnique = async () => {
        throw new Error("db down");
    };
    try {
        assert.equal((await svc.notify(TWO, { title: "x", message: "y" })).skipped, "ERROR");
    } finally {
        prisma.userNotificationPreference.findUnique = original;
    }
});
