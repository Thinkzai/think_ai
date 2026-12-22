// J9: course catalog APIs over the real routes and auth middleware. The
// database is an in-memory stub, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j9-course-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
delete process.env.AWS_S3_BUCKET;
delete process.env.MEDIA_CDN_URL;

const prisma = require("./config/database");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    2: { id: 2, name: "Inst Ira", email: "ira@x.test", role: "Instructor" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
};
const ADMIN = 1, IRA = 2, LEE = 4, TWO = 6;

let nextId = 100;
const courses = new Map();
const modules = new Map();
const lessons = new Map();
// Lee has access to course 1 through a batch; Two has none.
const enrollments = [{ id: 1, studentEmail: "lee@x.test", courseAccess: true, courseId: 1 }];

function addCourse(data) {
    const row = { id: data.id ?? nextId++, description: "", category: "Programming", price: 0, duration: "4 weeks", thumbnail: null, videoUrl: null, instructorName: null, status: "ACTIVE", createdAt: new Date(Date.now() + nextId), updatedAt: new Date(), ...data };
    courses.set(row.id, row);
    return row;
}
addCourse({ id: 1, title: "Java Full Stack", description: "Spring and React", price: 4999 });
addCourse({ id: 2, title: "Python for Data", category: "Data", price: 2999 });
addCourse({ id: 3, title: "Draft Rust Course", price: 1999, status: "INACTIVE" });
addCourse({ id: 4, title: "Empty Course", price: 999, status: "INACTIVE" });
modules.set(10, { id: 10, courseId: 1, title: "Basics", description: null, order: 1 });
modules.set(20, { id: 20, courseId: 2, title: "Pandas", description: null, order: 1 });
modules.set(30, { id: 30, courseId: 3, title: "Ownership", description: null, order: 1 });
lessons.set(11, { id: 11, moduleId: 10, title: "Intro", content: "secret notes", videoUrl: "https://cdn.test/intro.mp4", duration: "10m", durationSeconds: 600, order: 1 });
lessons.set(31, { id: 31, moduleId: 30, title: "Borrowing", content: "x", videoUrl: null, duration: "5m", durationSeconds: 300, order: 1 });

const ci = (a, b) => String(a ?? "").toLowerCase().includes(String(b).toLowerCase());
function matchesCourse(row, where = {}) {
    if (where.status && row.status !== where.status) return false;
    if (where.title?.contains && !ci(row.title, where.title.contains)) return false;
    if (where.category?.equals && String(row.category).toLowerCase() !== where.category.equals.toLowerCase()) return false;
    if (where.price?.gte !== undefined && row.price < where.price.gte) return false;
    if (where.price?.lte !== undefined && row.price > where.price.lte) return false;
    if (where.OR && !where.OR.some((cond) => Object.entries(cond).every(([k, v]) => ci(row[k], v.contains)))) return false;
    return true;
}
function sortBy(rows, orderBy) {
    const [first] = Array.isArray(orderBy) ? orderBy : [orderBy || {}];
    const [key, dir] = Object.entries(first || {})[0] || ["id", "asc"];
    return [...rows].sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (dir === "desc" ? -1 : 1));
}
const pick = (row, select) => (select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]])) : row);
const lessonsOf = (moduleId) => [...lessons.values()].filter((l) => l.moduleId === moduleId);

const saved = {};
function stub(model, method, fn) {
    saved[`${model}.${method}`] = prisma[model][method];
    prisma[model][method] = fn;
}
stub("user", "findUnique", async ({ where }) => users[where.id] || null);

stub("course", "findUnique", async ({ where, select }) => (courses.has(where.id) ? pick(courses.get(where.id), select) : null));
stub("course", "findMany", async ({ where, orderBy, skip = 0, take = 20, select, include }) =>
    sortBy([...courses.values()].filter((r) => matchesCourse(r, where)), orderBy)
        .slice(skip, skip + take)
        .map((r) => ({ ...pick(r, select), ...(include ? { _count: { modules: [...modules.values()].filter((m) => m.courseId === r.id).length } } : {}) })));
stub("course", "count", async ({ where }) => [...courses.values()].filter((r) => matchesCourse(r, where)).length);
stub("course", "update", async ({ where, data }) => Object.assign(courses.get(where.id), data, { updatedAt: new Date() }));

stub("module", "findUnique", async ({ where }) => modules.get(where.id) || null);
stub("module", "findFirst", async ({ where }) => sortBy([...modules.values()].filter((m) => m.courseId === where.courseId), { order: "desc" })[0] || null);
stub("module", "findMany", async ({ where }) =>
    sortBy([...modules.values()].filter((m) => m.courseId === where.courseId), { order: "asc" }).map((m) => ({ ...m, _count: { lessons: lessonsOf(m.id).length } })));
stub("module", "create", async ({ data }) => {
    const row = { id: nextId++, description: null, ...data };
    modules.set(row.id, row);
    return row;
});
stub("module", "update", async ({ where, data }) => Object.assign(modules.get(where.id), data));
stub("module", "delete", async ({ where }) => {
    const row = modules.get(where.id);
    modules.delete(where.id);
    lessonsOf(where.id).forEach((l) => lessons.delete(l.id)); // cascade
    return row;
});

stub("lesson", "count", async ({ where }) =>
    [...lessons.values()].filter((l) => modules.get(l.moduleId)?.courseId === where.module.courseId).length);
stub("lesson", "findUnique", async ({ where }) => lessons.get(where.id) || null);
stub("lesson", "findFirst", async ({ where }) => sortBy(lessonsOf(where.moduleId), { order: "desc" })[0] || null);
stub("lesson", "findMany", async ({ where, select }) => sortBy(lessonsOf(where.moduleId), { order: "asc" }).map((l) => pick(l, select)));
stub("lesson", "create", async ({ data }) => {
    const row = { id: nextId++, description: null, content: null, videoUrl: null, duration: null, durationSeconds: 0, ...data };
    lessons.set(row.id, row);
    return row;
});
stub("lesson", "update", async ({ where, data }) => Object.assign(lessons.get(where.id), data));
stub("lesson", "delete", async ({ where }) => {
    const row = lessons.get(where.id);
    lessons.delete(where.id);
    return row;
});

stub("enrollment", "findFirst", async ({ where }) =>
    enrollments.find(
        (e) => e.studentEmail.toLowerCase() === where.studentEmail.equals.toLowerCase() && e.courseAccess === where.courseAccess && e.courseId === where.batch.courseId
    ) || null);

const courseCatalogRoutes = require("./routes/courseCatalogRoutes");
const courseRoutes = require("./routes/courseRoutes");
const catalogService = require("./services/courseCatalogService");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        prisma[model][method] = fn;
    }
});

// ---------------- HTTP ----------------
let base;
let server;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/courses", courseCatalogRoutes);
    app.use("/api/courses", courseRoutes);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api/courses`;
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
const titles = (r) => r.body.data.map((c) => c.title);

// ---------------- search + visibility ----------------

test("TC-J9-01: search is public and returns published courses only", async () => {
    const r = await call("GET", "/search");
    assert.equal(r.status, 200);
    assert.deepEqual(titles(r).sort(), ["Java Full Stack", "Python for Data"]);
    assert.equal(r.body.pagination.total, 2);
    assert.equal(r.body.data.find((c) => c.id === 1).moduleCount, 1);
});

test("TC-J9-02: search filters by text, category, price range, and sorts", async () => {
    assert.deepEqual(titles(await call("GET", "/search?q=spring")), ["Java Full Stack"]);
    assert.deepEqual(titles(await call("GET", "/search?category=data")), ["Python for Data"]);
    assert.deepEqual(titles(await call("GET", "/search?minPrice=3000")), ["Java Full Stack"]);
    assert.deepEqual(titles(await call("GET", "/search?sort=price_asc")), ["Python for Data", "Java Full Stack"]);
    const page = await call("GET", "/search?limit=1&page=2&sort=title");
    assert.deepEqual(titles(page), ["Python for Data"]);
    assert.equal(page.body.pagination.totalPages, 2);
});

test("TC-J9-03: learners cannot use status to see drafts; staff can", async () => {
    assert.deepEqual(titles(await call("GET", "/search?status=INACTIVE", { as: LEE })).sort(), ["Java Full Stack", "Python for Data"]);
    assert.deepEqual(titles(await call("GET", "/search?status=INACTIVE", { as: IRA })).sort(), ["Draft Rust Course", "Empty Course"]);
    assert.equal((await call("GET", "/search", { as: ADMIN })).body.pagination.total, 4);
});

test("TC-J9-04: bad search queries are 400 with the field", async () => {
    for (const [qs, field] of [["sort=cheapest", "sort"], ["minPrice=500&maxPrice=100", "minPrice"], ["limit=500", "limit"]]) {
        const r = await call("GET", `/search?${qs}`);
        assert.equal(r.status, 400, qs);
        assert.equal(r.body.code, "VALIDATION_ERROR");
        assert.equal(r.body.field, field);
    }
});

test("TC-J9-05: /search is not swallowed by GET /:id, and drafts are hidden from the old list and detail routes", async () => {
    const list = await call("GET", "/");
    assert.equal(list.status, 200);
    assert.ok(!JSON.stringify(list.body).includes("Draft Rust Course"));
    assert.equal((await call("GET", "/3")).status, 404);
    assert.equal((await call("GET", "/3", { as: LEE })).status, 404);
    const staff = await call("GET", "/3", { as: ADMIN });
    assert.equal(staff.status, 200);
    assert.ok(JSON.stringify(staff.body).includes("Draft Rust Course"));
});

test("TC-J9-06: a bad or expired token on a public route is 401, not silently anonymous", async () => {
    const res = await fetch(`${base}/search`, { headers: { Authorization: "Bearer not-a-jwt" } });
    assert.equal(res.status, 401);
});

// ---------------- publish / unpublish ----------------

test("TC-J9-07: only admins can publish or unpublish", async () => {
    assert.equal((await call("POST", "/3/publish")).status, 401);
    assert.equal((await call("POST", "/3/publish", { as: LEE })).status, 403);
    assert.equal((await call("POST", "/3/publish", { as: IRA })).status, 403);
    assert.equal((await call("PATCH", "/1/unpublish", { as: LEE })).status, 403);
});

test("TC-J9-08: publishing an empty course is refused with COURSE_EMPTY", async () => {
    const r = await call("POST", "/4/publish", { as: ADMIN });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "COURSE_EMPTY");
    assert.equal(courses.get(4).status, "INACTIVE");
});

test("TC-J9-09: publish then unpublish changes what learners can see", async () => {
    const pub = await call("POST", "/3/publish", { as: ADMIN });
    assert.equal(pub.status, 200);
    assert.equal(pub.body.data.status, "ACTIVE");
    assert.equal((await call("POST", "/3/publish", { as: ADMIN })).body.message, "Course is already published");
    assert.ok(titles(await call("GET", "/search")).includes("Draft Rust Course"));

    const unpub = await call("PATCH", "/3/unpublish", { as: ADMIN });
    assert.equal(unpub.status, 200);
    assert.equal(unpub.body.data.status, "INACTIVE");
    assert.ok(!titles(await call("GET", "/search")).includes("Draft Rust Course"));
});

test("TC-J9-10: publish on a missing or bad id gives 404 / 400", async () => {
    assert.equal((await call("POST", "/999/publish", { as: ADMIN })).body.code, "COURSE_NOT_FOUND");
    const bad = await call("PATCH", "/abc/unpublish", { as: ADMIN });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "VALIDATION_ERROR");
});

// ---------------- thumbnail / video ----------------

test("TC-J9-11: admin saves an https thumbnail or video URL; http and learners are refused", async () => {
    const thumb = await call("POST", "/1/thumbnail", { as: ADMIN, body: { url: "https://cdn.test/java.png" } });
    assert.equal(thumb.status, 200);
    assert.equal(courses.get(1).thumbnail, "https://cdn.test/java.png");
    const video = await call("POST", "/1/video", { as: ADMIN, body: { url: "https://cdn.test/java.mp4" } });
    assert.equal(video.status, 200);
    assert.equal(courses.get(1).videoUrl, "https://cdn.test/java.mp4");

    assert.equal((await call("POST", "/1/thumbnail", { as: ADMIN, body: { url: "http://cdn.test/a.png" } })).status, 400);
    assert.equal((await call("POST", "/1/thumbnail", { as: LEE, body: { url: "https://cdn.test/a.png" } })).status, 403);
    assert.equal((await call("POST", "/999/video", { as: ADMIN, body: { url: "https://cdn.test/a.mp4" } })).status, 404);
});

test("TC-J9-12: upload request checks file type and size, and says when S3 is not set up", async () => {
    const wrongType = await call("POST", "/1/thumbnail", { as: ADMIN, body: { fileName: "a.gif", contentType: "image/gif", sizeBytes: 100 } });
    assert.equal(wrongType.status, 400);
    assert.equal(wrongType.body.code, "UNSUPPORTED_MEDIA_TYPE");
    const tooBig = await call("POST", "/1/thumbnail", { as: ADMIN, body: { fileName: "a.png", contentType: "image/png", sizeBytes: 6 * 1024 * 1024 } });
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.body.code, "FILE_TOO_LARGE");
    const noS3 = await call("POST", "/1/video", { as: ADMIN, body: { fileName: "a.mp4", contentType: "video/mp4", sizeBytes: 1000 } });
    assert.equal(noS3.status, 503);
    assert.equal(noS3.body.code, "S3_NOT_CONFIGURED");
});

test("TC-J9-13: with S3 set up, admin gets a presigned PUT URL under courses/<id>/", async () => {
    const env = { AWS_S3_BUCKET: "thinkz-media-test", AWS_ACCESS_KEY_ID: "AKIATESTTESTTEST", AWS_SECRET_ACCESS_KEY: "test-secret", MEDIA_CDN_URL: "https://media.thinkz.test/" };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    catalogService._setS3ClientForTests(null);
    try {
        const r = await call("POST", "/1/thumbnail", { as: ADMIN, body: { fileName: "My Cover!!.PNG", contentType: "image/png", sizeBytes: 2048 } });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        const up = r.body.data;
        assert.match(up.key, /^courses\/1\/thumbnail\/\d+-[0-9a-f]{8}-My-Cover-\.png$/);
        assert.equal(up.fileUrl, `https://media.thinkz.test/${up.key}`);
        assert.match(up.uploadUrl, /^https:\/\/thinkz-media-test\.s3\.[a-z0-9-]+\.amazonaws\.com\//);
        assert.match(up.uploadUrl, /X-Amz-Signature=/);
        assert.equal(up.method, "PUT");
        assert.equal(up.expiresIn, 900);
    } finally {
        for (const [k, v] of Object.entries(before)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        catalogService._setS3ClientForTests(null);
    }
});

// ---------------- nested modules ----------------

test("TC-J9-14: modules CRUD under a course, with order added automatically", async () => {
    const created = await call("POST", "/1/modules", { as: ADMIN, body: { title: "Collections" } });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.courseId, 1);
    assert.equal(created.body.data.order, 2);
    const mid = created.body.data.id;

    const list = await call("GET", "/1/modules");
    assert.deepEqual(list.body.data.map((m) => m.title), ["Basics", "Collections"]);
    assert.equal(list.body.data[0].lessonCount, 1);

    const upd = await call("PUT", `/1/modules/${mid}`, { as: ADMIN, body: { title: "Collections API" } });
    assert.equal(upd.body.data.title, "Collections API");
    assert.equal((await call("DELETE", `/1/modules/${mid}`, { as: ADMIN })).status, 200);
    assert.equal(modules.has(mid), false);
});

test("TC-J9-15: a module from another course is 404, so ids cannot be mixed", async () => {
    assert.equal((await call("GET", "/1/modules/20")).body.code, "MODULE_NOT_FOUND");
    assert.equal((await call("PUT", "/1/modules/20", { as: ADMIN, body: { title: "Hijack" } })).status, 404);
    assert.equal((await call("DELETE", "/1/modules/20", { as: ADMIN })).status, 404);
    assert.equal(modules.get(20).title, "Pandas");
});

test("TC-J9-16: module writes are admin-only and validated; draft course modules are hidden from learners", async () => {
    assert.equal((await call("POST", "/1/modules", { as: LEE, body: { title: "x module" } })).status, 403);
    assert.equal((await call("POST", "/1/modules", { body: { title: "x module" } })).status, 401);
    const bad = await call("POST", "/1/modules", { as: ADMIN, body: { title: "" } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.field, "title");
    assert.equal((await call("PUT", "/1/modules/10", { as: ADMIN, body: {} })).status, 400);
    assert.equal((await call("GET", "/3/modules", { as: LEE })).status, 404);
    assert.equal((await call("GET", "/3/modules", { as: IRA })).status, 200);
});

// ---------------- nested lessons ----------------

test("TC-J9-17: visitors and unenrolled learners get the lesson outline only", async () => {
    for (const as of [undefined, TWO]) {
        const r = await call("GET", "/1/modules/10/lessons", { as });
        assert.equal(r.status, 200);
        assert.equal(r.body.data[0].title, "Intro");
        assert.equal(r.body.data[0].videoUrl, undefined);
        assert.equal(r.body.data[0].content, undefined);
    }
    assert.equal((await call("GET", "/1/modules/10/lessons/11")).status, 401);
    const denied = await call("GET", "/1/modules/10/lessons/11", { as: TWO });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, "COURSE_ACCESS_REQUIRED");
});

test("TC-J9-18: enrolled learners and staff get full lessons", async () => {
    const list = await call("GET", "/1/modules/10/lessons", { as: LEE });
    assert.equal(list.body.data[0].videoUrl, "https://cdn.test/intro.mp4");
    const one = await call("GET", "/1/modules/10/lessons/11", { as: LEE });
    assert.equal(one.status, 200);
    assert.equal(one.body.data.content, "secret notes");
    assert.equal((await call("GET", "/1/modules/10/lessons/11", { as: IRA })).status, 200);
    // Enrolled in course 1 does not open course 2.
    assert.equal((await call("GET", "/2/modules/20/lessons", { as: LEE })).body.data[0], undefined);
});

test("TC-J9-19: lessons CRUD under a module; wrong module or course is 404", async () => {
    const created = await call("POST", "/1/modules/10/lessons", { as: ADMIN, body: { title: "Variables", videoUrl: "https://cdn.test/v.mp4", durationSeconds: 420 } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.moduleId, 10);
    assert.equal(created.body.data.order, 2);
    const lid = created.body.data.id;

    assert.equal((await call("GET", `/2/modules/10/lessons/${lid}`, { as: ADMIN })).body.code, "MODULE_NOT_FOUND");
    assert.equal((await call("GET", `/2/modules/20/lessons/${lid}`, { as: ADMIN })).body.code, "LESSON_NOT_FOUND");

    const upd = await call("PUT", `/1/modules/10/lessons/${lid}`, { as: ADMIN, body: { title: "Variables and types" } });
    assert.equal(upd.body.data.title, "Variables and types");
    assert.equal((await call("PUT", `/1/modules/10/lessons/${lid}`, { as: ADMIN, body: { videoUrl: "javascript:alert(1)" } })).status, 400);
    assert.equal((await call("PUT", `/1/modules/10/lessons/${lid}`, { as: ADMIN, body: { moduleId: 20 } })).status, 400);
    assert.equal((await call("DELETE", `/1/modules/10/lessons/${lid}`, { as: LEE })).status, 403);
    assert.equal((await call("DELETE", `/1/modules/10/lessons/${lid}`, { as: ADMIN })).status, 200);
    assert.equal(lessons.has(lid), false);
});
