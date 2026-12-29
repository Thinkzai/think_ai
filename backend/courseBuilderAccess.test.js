// Instructor course builder: module and lesson writes need the "edit_courses"
// permission (Admin and Instructor by default), not the Admin role only.
// Controllers and the user lookup are stubbed; the real routes and permission
// middleware are used.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "course-builder-test-secret-with-enough-length";
process.env.TOKEN_REVOCATION_SYNC = "off";

const prisma = require("./config/database");
const revocation = require("./services/accessTokenRevocation");
const permissionService = require("./services/permissionService");
const { getTokenSecret } = require("./config/authConfig");

const users = [
    { id: 1, email: "admin@example.com", role: "Admin", status: "ACTIVE", name: "Admin" },
    { id: 2, email: "instructor@example.com", role: "Instructor", status: "ACTIVE", name: "Instructor" },
    { id: 3, email: "ta@example.com", role: "TA", status: "ACTIVE", name: "TA" },
    { id: 4, email: "learner@example.com", role: "Learner", status: "ACTIVE", name: "Learner" },
];
const savedFind = prisma.user.findUnique;
prisma.user.findUnique = async ({ where }) => users.find((u) => u.id === where.id) || null;

// Controllers answer directly, so the test only measures the access check.
function fakeController(file, names) {
    const full = require.resolve(path.join(__dirname, "controllers", file));
    const exports = Object.fromEntries(names.map((n) => [n, (req, res) => res.status(n.startsWith("create") ? 201 : 200).json({ success: true, handler: n })]));
    require.cache[full] = { id: full, filename: full, loaded: true, exports };
}
fakeController("moduleController", ["getAllModules", "getModuleById", "getModulesByCourseId", "createModule", "updateModule", "deleteModule"]);
fakeController("lessonController", ["getAllLessons", "getLessonById", "getLessonsByModuleId", "createLesson", "updateLesson", "deleteLesson"]);

let server;
let base;
test.before(async () => {
    permissionService.resetForTests();
    const app = express();
    app.use(express.json());
    app.use("/api/modules", require("./routes/moduleRoutes"));
    app.use("/api/lessons", require("./routes/lessonRoutes"));
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, code: err.code }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    prisma.user.findUnique = savedFind;
    permissionService.resetForTests();
    revocation._reset();
    await new Promise((resolve) => server.close(resolve));
});

const token = (id) => {
    const u = users.find((x) => x.id === id);
    return jwt.sign({ id: u.id, email: u.email, role: u.role, iatMs: Date.now() }, getTokenSecret(), { expiresIn: "1h", jwtid: `cb-${id}-${Math.random()}` });
};
async function call(method, url, body, userId) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { "Content-Type": "application/json", ...(userId ? { Authorization: `Bearer ${token(userId)}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
}

const moduleBody = { title: "Loops and Functions", description: "Week 2", courseId: 10, order: 2 };
const lessonBody = { title: "for loops", moduleId: 8, content: "Repeat work with for.", videoUrl: "https://example.com/v.mp4", duration: "10 min", order: 1 };
const writes = [
    ["POST", "/api/modules", moduleBody],
    ["PUT", "/api/modules/8", { title: "Loops (updated)" }],
    ["DELETE", "/api/modules/8"],
    ["POST", "/api/lessons", lessonBody],
    ["PUT", "/api/lessons/5", { title: "for loops (updated)", videoUrl: "https://example.com/v2.mp4" }],
    ["DELETE", "/api/lessons/5"],
];

test("TC-CB-01: instructors can create, edit and delete modules and lessons", async () => {
    for (const [method, url, body] of writes) {
        const r = await call(method, url, body, 2);
        assert.notEqual(r.status, 403, `${method} ${url} refused for Instructor: ${JSON.stringify(r.body)}`);
        assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
    }
});

test("TC-CB-02: admins still can; TAs and learners cannot; no sign-in is 401", async () => {
    for (const [method, url, body] of writes) {
        assert.ok((await call(method, url, body, 1)).status < 300, `${method} ${url} Admin`);
        const ta = await call(method, url, body, 3);
        assert.equal(ta.status, 403, `${method} ${url} TA`);
        assert.equal(ta.body.code, "PERMISSION_DENIED");
        assert.equal((await call(method, url, body, 4)).status, 403, `${method} ${url} Learner`);
        assert.equal((await call(method, url, body)).status, 401, `${method} ${url} anonymous`);
    }
});

test("TC-CB-03: the admin's Role permissions setting decides (J15)", async () => {
    try {
        permissionService.setOverride("Instructor", "edit_courses", "deny", "Admin");
        assert.equal((await call("POST", "/api/modules", moduleBody, 2)).status, 403);
        permissionService.setOverride("Instructor", "edit_courses", null, "Admin");
        permissionService.setOverride("TA", "edit_courses", "allow", "Admin");
        assert.equal((await call("POST", "/api/lessons", lessonBody, 3)).status, 201);
    } finally {
        permissionService.resetForTests();
    }
});

test("TC-CB-04: reading modules and lessons is unchanged", async () => {
    assert.equal((await call("GET", "/api/modules/course/10", undefined, 4)).status, 200);
    assert.equal((await call("GET", "/api/lessons/module/8", undefined, 4)).status, 200);
});
