// J14: forum APIs over the real routes and auth middleware. The database is an
// in-memory stub (enough of Prisma's filters for these queries), so no Postgres
// is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j14-forum-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
process.env.FORUM_WRITE_LIMIT_PER_MINUTE = "1000"; // tests post far more than 20 times a minute

const prisma = require("./config/database");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
    7: { id: 7, name: "Banned Ben", email: "ben@x.test", role: "Learner" },
};
const ADMIN = 1, LEE = 4, TWO = 6, BEN = 7;

let db;
let seq;
function reset() {
    seq = 1;
    db = { members: new Map(), threads: [], comments: [], tags: [], threadTags: [], bookmarks: [], reports: [], audit: [], notes: [], categories: [{ id: "c-java", name: "Java", slug: "java" }] };
    db.members.set("7", { id: "7", lmsUserId: 7, name: "Banned Ben", username: "ben_7", email: "ben@x.test", role: "Learner", banned: true, muted: false });
}
const now = () => new Date(Date.UTC(2026, 11, 22, 10, 0, seq++));

// --- tiny Prisma-style filter matcher (only the shapes the forum code uses) ---
const lower = (v) => String(v ?? "").toLowerCase();
function matchValue(value, cond) {
    if (cond === undefined) return true;
    if (cond === null || typeof cond !== "object" || cond instanceof Date) return value === cond;
    if ("equals" in cond) return cond.mode === "insensitive" ? lower(value) === lower(cond.equals) : value === cond.equals;
    if ("contains" in cond) return cond.mode === "insensitive" ? lower(value).includes(lower(cond.contains)) : String(value ?? "").includes(cond.contains);
    if ("not" in cond) return value !== cond.not;
    if ("in" in cond) return cond.in.includes(value);
    if ("gte" in cond || "lte" in cond) return (!cond.gte || value >= cond.gte) && (!cond.lte || value <= cond.lte);
    return true;
}
const threadTagNames = (t) => db.threadTags.filter((x) => x.discussionId === t.id).map((x) => db.tags.find((g) => g.id === x.tagId));
function matchThread(t, where = {}) {
    for (const [k, v] of Object.entries(where)) {
        if (k === "OR") { if (!v.some((w) => matchThread(t, w))) return false; continue; }
        if (k === "AND") { if (!v.every((w) => matchThread(t, w))) return false; continue; }
        if (k === "tags") { if (!threadTagNames(t).some((g) => matchValue(g.name, v.some.tag.name))) return false; continue; }
        if (k === "comments") { if (!db.comments.some((c) => c.discussionId === t.id && matchComment(c, v.some))) return false; continue; }
        if (k === "author") { const a = db.members.get(t.authorId); if (!v.OR.some((w) => Object.entries(w).every(([f, c]) => matchValue(a[f], c)))) return false; continue; }
        if (!matchValue(t[k], v)) return false;
    }
    return true;
}
function matchComment(c, where = {}) {
    return Object.entries(where).every(([k, v]) => (k === "discussion" ? matchThread(db.threads.find((t) => t.id === c.discussionId), v) : matchValue(c[k], v)));
}
function withThread(t) {
    if (!t) return null;
    return {
        ...t,
        author: db.members.get(t.authorId),
        category: db.categories.find((c) => c.id === t.categoryId) || null,
        tags: threadTagNames(t).map((tag) => ({ tag })),
        votes: [],
        _count: { comments: db.comments.filter((c) => c.discussionId === t.id && !c.hidden).length },
    };
}
const withComment = (c) => (c ? { ...c, author: db.members.get(c.authorId) } : null);
const sortThreads = (rows) => [...rows].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt);

const saved = {};
function stub(model, method, fn) {
    const target = model ? prisma[model] : prisma;
    saved[`${model || "$"}.${method}`] = target[method];
    target[method] = fn;
}
stub("user", "findUnique", async ({ where }) => users[where.id] || null);
stub("communityUser", "findUnique", async ({ where }) => db.members.get(where.id) || null);
stub("communityUser", "upsert", async ({ where, create, update }) => {
    const row = db.members.has(where.id) ? Object.assign(db.members.get(where.id), update) : { banned: false, muted: false, ...create };
    db.members.set(where.id, row);
    return { ...row };
});
stub("communityUser", "findMany", async ({ where }) => [...db.members.values()].filter((m) => matchValue(m.username, where.username) && matchValue(m.id, where.id)));
stub("forumCategory", "findUnique", async ({ where }) => db.categories.find((c) => c.id === where.id) || null);
stub("forumTag", "findFirst", async ({ where }) => db.tags.find((t) => where.OR.some((w) => Object.entries(w).every(([k, v]) => t[k] === v))) || null);
stub("forumTag", "create", async ({ data }) => (db.tags.push({ ...data }), { ...data }));
stub("forumTag", "findMany", async ({ where }) =>
    db.tags
        .filter((t) => matchValue(t.name, where?.name))
        .map((t) => ({ ...t, _count: { discussions: db.threadTags.filter((x) => x.tagId === t.id && !db.threads.find((d) => d.id === x.discussionId).hidden).length } })));
stub("forumDiscussion", "create", async ({ data }) => {
    const t = { id: `t${seq}`, title: data.title, body: data.body, authorId: data.authorId, categoryId: data.categoryId, solved: false, hidden: false, flagged: false, pinned: false, views: 0, seedUpvotes: 0, seedDownvotes: 0, createdAt: now(), updatedAt: now() };
    db.threads.push(t);
    for (const entry of data.tags?.create || []) db.threadTags.push({ discussionId: t.id, tagId: entry.tag.connect.id });
    return withThread(t);
});
stub("forumDiscussion", "findUnique", async ({ where }) => withThread(db.threads.find((t) => t.id === where.id)));
stub("forumDiscussion", "findFirst", async ({ where }) => withThread(db.threads.find((t) => matchThread(t, where))));
stub("forumDiscussion", "count", async ({ where }) => db.threads.filter((t) => matchThread(t, where)).length);
stub("forumDiscussion", "findMany", async ({ where, skip = 0, take = 20 }) => sortThreads(db.threads.filter((t) => matchThread(t, where))).slice(skip, skip + take).map(withThread));
stub("forumDiscussion", "update", async ({ where, data }) => {
    const t = db.threads.find((x) => x.id === where.id);
    const { tags, ...rest } = data;
    Object.assign(t, rest, { updatedAt: now() });
    if (tags) {
        db.threadTags = db.threadTags.filter((x) => x.discussionId !== t.id);
        for (const entry of tags.create) db.threadTags.push({ discussionId: t.id, tagId: entry.tag.connect.id });
    }
    return withThread(t);
});
stub("forumDiscussion", "updateMany", async ({ where, data }) => {
    const hit = db.threads.filter((t) => matchThread(t, where));
    for (const t of hit) for (const [k, v] of Object.entries(data)) t[k] = v && typeof v === "object" && "increment" in v ? t[k] + v.increment : v;
    return { count: hit.length };
});
stub("forumComment", "create", async ({ data }) => {
    const c = { id: `r${seq}`, hidden: false, flagged: false, createdAt: now(), updatedAt: now(), ...data };
    db.comments.push(c);
    return withComment(c);
});
stub("forumComment", "findFirst", async ({ where }) => withComment(db.comments.find((c) => matchComment(c, where))));
stub("forumComment", "findUnique", async ({ where }) => withComment(db.comments.find((c) => c.id === where.id)));
stub("forumComment", "findMany", async ({ where }) => db.comments.filter((c) => matchComment(c, where)).map(withComment));
stub("forumComment", "update", async ({ where, data }) => withComment(Object.assign(db.comments.find((c) => c.id === where.id), data)));
stub("forumNotification", "create", async ({ data }) => ({ id: `fn${seq++}`, ...data }));
stub("forumBookmark", "findUnique", async ({ where }) => db.bookmarks.find((b) => b.userId === where.userId_discussionId.userId && b.discussionId === where.userId_discussionId.discussionId) || null);
stub("forumBookmark", "upsert", async ({ create }) => {
    const row = { id: seq++, createdAt: now(), ...create };
    db.bookmarks.push(row);
    return row;
});
stub("forumBookmark", "deleteMany", async ({ where }) => {
    const before = db.bookmarks.length;
    db.bookmarks = db.bookmarks.filter((b) => !((where.userId === undefined || b.userId === where.userId) && b.discussionId === where.discussionId));
    return { count: before - db.bookmarks.length };
});
stub("forumBookmark", "findMany", async ({ where }) =>
    db.bookmarks.filter((b) => b.userId === where.userId && !db.threads.find((t) => t.id === b.discussionId).hidden).reverse().map((b) => ({ ...b, discussion: withThread(db.threads.find((t) => t.id === b.discussionId)) })));
const reportTarget = (r, where) => (where.discussionId ? r.discussionId === where.discussionId : r.commentId === where.commentId);
stub("forumReport", "findFirst", async ({ where }) => db.reports.find((r) => r.authorId === where.authorId && reportTarget(r, where)) || null);
stub("forumReport", "create", async ({ data }) => (db.reports.push({ status: "open", createdAt: now(), ...data }), data));
stub("forumReport", "count", async ({ where }) => db.reports.filter((r) => reportTarget(r, where) && r.status === "open").length);
stub("forumReport", "updateMany", async ({ where, data }) => {
    const hit = db.reports.filter((r) => reportTarget(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
});
stub("forumAuditLog", "create", async ({ data }) => (db.audit.push({ ...data }), data));
stub("forumAuditLog", "updateMany", async ({ where, data }) => {
    const hit = db.audit.filter((a) => a.actorId === where.actorId && a.targetContentId === where.targetContentId && a.action === where.action && !a.detail);
    hit.forEach((a) => Object.assign(a, data));
    return { count: hit.length };
});
stub("userNotificationPreference", "findUnique", async () => null);
stub("userNotification", "create", async ({ data }) => (db.notes.push(data), { id: db.notes.length, ...data, readAt: null, createdAt: new Date() }));

const forumApi = require("./routes/forumApiRoutes");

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
    // Let config/database finish its "Prisma Connected" log before test output.
    await prisma.$connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const app = express();
    app.use(express.json());
    app.use("/api/v1/forum", forumApi.v1Router);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api/v1/forum`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));
test.beforeEach(reset);

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, body } = {}) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}
const newThread = async (as = LEE, extra = {}) =>
    (await call("POST", "/threads", { as, body: { title: "How do Java streams work?", body: "I am confused by map and filter in Java streams.", tags: ["java", "streams"], ...extra } })).body.data;

// ---------------- threads ----------------

test("TC-J14-01: create a thread; tags are cleaned; sign-in required", async () => {
    const r = await call("POST", "/threads", { as: LEE, body: { title: "  Arrays question  ", body: "How do I sort an array in Java?", tags: ["#Java", "java", "Arrays"], categoryId: "c-java" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.title, "Arrays question");
    assert.deepEqual(r.body.data.tags.sort(), ["arrays", "java"]);
    assert.equal(r.body.data.authorId, String(LEE));
    assert.equal((await call("POST", "/threads", { body: { title: "x", body: "y" } })).status, 401);
});

test("TC-J14-02: thread validation", async () => {
    for (const [body, field] of [
        [{ title: "Hey", body: "long enough body text" }, "title"],
        [{ title: "Valid title", body: "short" }, "body"],
        [{ title: "Valid title", body: "long enough body text", tags: ["a", "b", "c", "d", "e", "f", "g"] }, "tags"],
        [{ title: "Valid title", body: "long enough body text", authorId: "1" }, undefined],
    ]) {
        const r = await call("POST", "/threads", { as: LEE, body });
        assert.equal(r.status, 400, JSON.stringify(body));
        if (field) assert.equal(r.body.field, field);
    }
    const r = await call("POST", "/threads", { as: LEE, body: { title: "Valid title", body: "long enough body text", categoryId: "c-nope" } });
    assert.equal(r.body.code, "CATEGORY_NOT_FOUND");
});

test("TC-J14-03: list threads with filters and paging; get one counts a view", async () => {
    const a = await newThread(LEE);
    await newThread(TWO, { title: "Python loops help", body: "Why does my python for loop never end?", tags: ["python"] });
    let r = await call("GET", "/threads", { as: LEE });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.length, 2);
    assert.equal(r.body.meta.total, 2);
    r = await call("GET", "/threads?tags=python", { as: LEE });
    assert.deepEqual(r.body.data.map((t) => t.title), ["Python loops help"]);
    r = await call("GET", "/threads?limit=1&page=2", { as: LEE });
    assert.equal(r.body.data.length, 1);
    r = await call("GET", `/threads/${a.id}`, { as: TWO });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.views, 1);
    assert.equal(r.body.data.canEdit, false);
    assert.equal(r.body.data.bookmarked, false);
});

test("TC-J14-04: only the author or a moderator can edit; tags are replaced; moderator edits are audited", async () => {
    const t = await newThread(LEE);
    let r = await call("PATCH", `/threads/${t.id}`, { as: TWO, body: { title: "Hijacked title" } });
    assert.equal(r.status, 403);
    r = await call("PATCH", `/threads/${t.id}`, { as: LEE, body: { title: "Java streams map vs filter", tags: ["java"] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.title, "Java streams map vs filter");
    assert.deepEqual(r.body.data.tags, ["java"]);
    assert.equal(db.audit.length, 0);
    r = await call("PATCH", `/threads/${t.id}`, { as: ADMIN, body: { body: "Edited by a moderator for clarity." } });
    assert.equal(r.status, 200);
    assert.equal(db.audit[0].action, "edit_thread");
    assert.equal((await call("PATCH", `/threads/${t.id}`, { as: LEE, body: {} })).status, 400);
});

test("TC-J14-05: delete hides the thread (author or moderator), removes bookmarks, and is audited", async () => {
    const t = await newThread(LEE);
    await call("POST", "/bookmarks", { as: TWO, body: { threadId: t.id } });
    assert.equal((await call("DELETE", `/threads/${t.id}`, { as: TWO })).status, 403);
    const r = await call("DELETE", `/threads/${t.id}`, { as: LEE });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { id: t.id, deleted: true });
    assert.equal(db.threads[0].hidden, true);
    assert.equal(db.bookmarks.length, 0);
    assert.equal(db.audit[0].action, "delete_own_thread");
    assert.equal((await call("GET", `/threads/${t.id}`, { as: TWO })).status, 404);
    assert.equal((await call("GET", "/threads", { as: TWO })).body.data.length, 0);
});

test("TC-J14-06: solved - author or moderator only; strict body", async () => {
    const t = await newThread(LEE);
    assert.equal((await call("PATCH", `/threads/${t.id}/solved`, { as: TWO, body: { solved: true } })).status, 403);
    assert.equal((await call("PATCH", `/threads/${t.id}/solved`, { as: LEE, body: { solved: "yes" } })).status, 400);
    let r = await call("PATCH", `/threads/${t.id}/solved`, { as: LEE, body: { solved: true } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.solved, true);
    r = await call("PATCH", `/threads/${t.id}/solved`, { as: ADMIN, body: { solved: false } });
    assert.equal(r.body.data.solved, false);
    assert.equal((await call("PATCH", "/threads/missing/solved", { as: LEE, body: { solved: true } })).status, 404);
});

// ---------------- replies ----------------

test("TC-J14-07: reply, nested reply, and the thread author is notified in the J13 bell", async () => {
    const t = await newThread(LEE);
    let r = await call("POST", `/threads/${t.id}/replies`, { as: TWO, body: { body: "Use filter first, then map." } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const parent = r.body.data;
    r = await call("POST", `/threads/${t.id}/replies`, { as: LEE, body: { body: "Thanks, that worked!", parentId: parent.id } });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.parentId, parent.id);
    r = await call("GET", `/threads/${t.id}/replies`, { as: TWO });
    assert.equal(r.body.data.length, 2);
    assert.equal(db.notes.length, 1, "only the other person's reply notifies the author");
    assert.equal(db.notes[0].userId, LEE);
    assert.equal(db.notes[0].category, "forumReplies");
});

test("TC-J14-08: reply validation: empty body, unknown parent, missing thread", async () => {
    const t = await newThread(LEE);
    assert.equal((await call("POST", `/threads/${t.id}/replies`, { as: TWO, body: { body: " " } })).status, 400);
    const r = await call("POST", `/threads/${t.id}/replies`, { as: TWO, body: { body: "hello there", parentId: "nope" } });
    assert.equal(r.body.code, "PARENT_REPLY_NOT_FOUND");
    assert.equal((await call("POST", "/threads/missing/replies", { as: TWO, body: { body: "hello there" } })).status, 404);
});

// ---------------- tags + search ----------------

test("TC-J14-09: tags with thread counts, most used first", async () => {
    await newThread(LEE);
    await newThread(TWO, { title: "Java generics question", body: "What does <? extends T> mean in Java?", tags: ["java"] });
    const r = await call("GET", "/tags", { as: LEE });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.map((t) => [t.name, t.threadCount]), [["java", 2], ["streams", 1]]);
});

test("TC-J14-10: search by title, body, tag and reply text; short queries refused", async () => {
    const a = await newThread(LEE);
    await newThread(TWO, { title: "Python loops help", body: "Why does my python for loop never end?", tags: ["python"] });
    await call("POST", `/threads/${a.id}/replies`, { as: TWO, body: { body: "Try the Collectors.groupingBy helper." } });
    let r = await call("GET", "/search?q=python", { as: LEE });
    assert.deepEqual(r.body.data.map((t) => t.matchedIn), ["title"]);
    r = await call("GET", "/search?q=groupingBy", { as: LEE });
    assert.equal(r.body.data.length, 1);
    assert.equal(r.body.data[0].id, a.id);
    assert.equal(r.body.data[0].matchedIn, "reply");
    r = await call("GET", "/search?q=streams", { as: LEE });
    assert.equal(r.body.data.length, 1);
    assert.equal(r.body.meta.total, 1);
    assert.equal((await call("GET", "/search?q=a", { as: LEE })).status, 400);
    assert.equal((await call("GET", "/search", { as: LEE })).body.field, "q");
});

// ---------------- flags + moderation ----------------

test("TC-J14-11: flag once per person; own posts can't be flagged; 3 flags mark it for review", async () => {
    const t = await newThread(LEE);
    assert.equal((await call("POST", "/flags", { as: LEE, body: { type: "thread", id: t.id, reason: "spam" } })).body.code, "CANNOT_FLAG_OWN_POST");
    let r = await call("POST", "/flags", { as: TWO, body: { type: "thread", id: t.id, reason: "spam link" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.reportCount, 1);
    r = await call("POST", "/flags", { as: TWO, body: { type: "thread", id: t.id, reason: "spam link" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.alreadyReported, true);
    assert.equal(r.body.data.reportCount, 1);
    // Two more distinct reporters reach the review threshold (3).
    db.members.set("8", { id: "8", name: "R8", username: "r8", role: "Learner", banned: false });
    db.reports.push({ authorId: "8", discussionId: t.id, status: "open", createdAt: new Date() });
    await call("POST", "/flags", { as: ADMIN, body: { type: "thread", id: t.id, reason: "off topic" } });
    assert.equal(db.threads[0].flagged, true);
    assert.equal((await call("POST", "/flags", { as: TWO, body: { type: "post", id: t.id, reason: "x" } })).status, 400);
    assert.equal((await call("POST", "/flags", { as: TWO, body: { type: "reply", id: "missing", reason: "abuse" } })).status, 404);
});

test("TC-J14-12: moderator queue and actions are moderator-only and audited", async () => {
    const t = await newThread(LEE);
    db.threads[0].flagged = true;
    assert.equal((await call("GET", "/flags", { as: TWO })).status, 403);
    let r = await call("GET", "/flags", { as: ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.length, 1);
    assert.equal((await call("PATCH", `/posts/${t.id}/action`, { as: TWO, body: { type: "thread", action: "hide" } })).status, 403);
    r = await call("PATCH", `/posts/${t.id}/action`, { as: ADMIN, body: { type: "thread", action: "hide", reason: "spam" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.hidden, true);
    assert.equal(db.audit.at(-1).action, "hide_content");
    assert.equal(db.audit.at(-1).detail, "spam");
    r = await call("PATCH", `/posts/${t.id}/action`, { as: ADMIN, body: { type: "thread", action: "resolve" } });
    assert.equal(r.body.data.hidden, false);
    assert.equal(db.threads[0].flagged, false);
    r = await call("PATCH", `/posts/${t.id}/action`, { as: ADMIN, body: { type: "thread", action: "pin" } });
    assert.equal(r.body.data.pinned, true);
    assert.equal((await call("PATCH", `/posts/${t.id}/action`, { as: ADMIN, body: { type: "reply", action: "pin" } })).status, 400);
    assert.equal((await call("PATCH", `/posts/${t.id}/action`, { as: ADMIN, body: { type: "thread", action: "explode" } })).status, 400);
    assert.equal((await call("PATCH", "/posts/missing/action", { as: ADMIN, body: { type: "reply", action: "hide" } })).status, 404);
});

// ---------------- bookmarks ----------------

test("TC-J14-13: bookmark is idempotent; list; remove; unknown thread is 404", async () => {
    const t = await newThread(LEE);
    let r = await call("POST", "/bookmarks", { as: TWO, body: { threadId: t.id } });
    assert.equal(r.status, 201);
    assert.equal(r.body.created, true);
    r = await call("POST", "/bookmarks", { as: TWO, body: { threadId: t.id } });
    assert.equal(r.status, 200);
    assert.equal(r.body.created, false);
    assert.equal(db.bookmarks.length, 1);
    r = await call("GET", "/bookmarks", { as: TWO });
    assert.equal(r.body.data.length, 1);
    assert.equal(r.body.data[0].thread.id, t.id);
    assert.equal((await call("GET", `/threads/${t.id}`, { as: TWO })).body.data.bookmarked, true);
    assert.equal((await call("DELETE", `/bookmarks/${t.id}`, { as: TWO })).status, 200);
    assert.equal((await call("DELETE", `/bookmarks/${t.id}`, { as: TWO })).status, 404);
    assert.equal((await call("POST", "/bookmarks", { as: TWO, body: { threadId: "missing" } })).status, 404);
});

// ---------------- access ----------------

test("TC-J14-14: banned members are refused; every endpoint needs sign-in", async () => {
    assert.equal((await call("GET", "/threads", { as: BEN })).body.code, "COMMUNITY_BANNED");
    for (const [m, p] of [["GET", "/threads"], ["GET", "/tags"], ["GET", "/search?q=java"], ["POST", "/flags"], ["POST", "/bookmarks"], ["PATCH", "/posts/x/action"]]) {
        assert.equal((await call(m, p)).status, 401, `${m} ${p}`);
    }
});
