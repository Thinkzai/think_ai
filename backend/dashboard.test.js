// J4: admin dashboard metrics. The database is stubbed, so no Postgres is needed.
// Covers the 5 endpoints (valid / empty / boundary / invalid input) and admin-only access.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "dashboard-test-jwt-secret";

const prisma = require("./config/database");
const dashboardService = require("./services/dashboardService");
const dashboardRoutes = require("./routes/dashboardRoutes");
const { getTokenSecret, TOKEN_ALGORITHM } = require("./config/authConfig");

const NOW = new Date();
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const monthStart = new Date(NOW.getFullYear(), NOW.getMonth(), 1);

// ---------------- in-memory data ----------------
const db = {
    payments: [],
    enrollments: [],
    submissions: [],
    users: [],
};

function reset() {
    db.payments = [
        { id: 1, status: "CAPTURED", amount: 49900, currency: "INR", email: "a@x.com", courseTitle: "Java", createdAt: monthStart },
        { id: 2, status: "CAPTURED", amount: 99900, currency: "INR", email: "b@x.com", courseTitle: "Python", createdAt: NOW },
        { id: 3, status: "FAILED", amount: 10000, currency: "INR", createdAt: NOW },
        { id: 4, status: "CAPTURED", amount: 20000, currency: "INR", createdAt: new Date(monthStart.getFullYear(), monthStart.getMonth() - 1, 1, 0, 1) },
    ];
    db.enrollments = [
        { id: 1, studentName: "Asha", studentEmail: "a@x.com", enrollmentStatus: "ENROLLED", courseAccess: true, enrolledAt: daysAgo(1), progressAt: daysAgo(2), submittedAt: null, course: "Java" },
        { id: 2, studentName: "Ravi", studentEmail: "B@x.com", enrollmentStatus: "ENROLLED", courseAccess: false, enrolledAt: daysAgo(3), progressAt: null, submittedAt: daysAgo(5), course: "Python" },
        { id: 3, studentName: "Ravi", studentEmail: "b@x.com", enrollmentStatus: "ENROLLED", courseAccess: true, enrolledAt: daysAgo(40), progressAt: daysAgo(10), submittedAt: null, course: "Java" },
        { id: 4, studentName: "Old", studentEmail: "old@x.com", enrollmentStatus: "CANCELLED", courseAccess: false, enrolledAt: daysAgo(90), progressAt: daysAgo(80), submittedAt: null, course: "Java" },
    ];
    db.submissions = [
        { id: 1, status: "SUBMITTED", submittedAt: daysAgo(0.5), title: "Quiz 1", studentName: "Asha" },
        { id: 2, status: "GRADED", submittedAt: daysAgo(4), title: "Quiz 2", studentName: "Ravi" },
        { id: 3, status: "SUBMITTED", submittedAt: daysAgo(6), title: "Quiz 3", studentName: "Ravi" },
    ];
    db.users = [
        { role: "Learner", status: "ACTIVE" }, { role: "learner", status: "ACTIVE" },
        { role: "Learner", status: "INACTIVE" }, { role: "Admin", status: "ACTIVE" },
    ];
}
reset();

const inRange = (value, range = {}) =>
    (!range.gte || value >= range.gte) && (!range.lte || value <= range.lte) && (!range.lt || value < range.lt);

// ---------------- prisma stubs ----------------
const saved = {
    paymentAggregate: prisma.payment.aggregate,
    paymentFindMany: prisma.payment.findMany,
    enrollmentFindMany: prisma.enrollment.findMany,
    enrollmentCount: prisma.enrollment.count,
    submissionCount: prisma.assessmentSubmission.count,
    submissionFindMany: prisma.assessmentSubmission.findMany,
    userCount: prisma.user.count,
};

let failNext = false;
const maybeFail = () => {
    if (failNext) { failNext = false; throw new Error("db down"); }
};

prisma.payment.aggregate = async ({ where }) => {
    maybeFail();
    const rows = db.payments.filter((p) => p.status === where.status && inRange(p.createdAt, where.createdAt));
    return { _sum: { amount: rows.length ? rows.reduce((s, p) => s + p.amount, 0) : null }, _count: { _all: rows.length } };
};
prisma.payment.findMany = async ({ where, take }) =>
    db.payments.filter((p) => p.status === where.status).sort((a, b) => b.createdAt - a.createdAt).slice(0, take);
prisma.enrollment.findMany = async ({ where, take }) => {
    if (where?.OR) {
        const since = where.OR[0].lessonProgress.some.updatedAt.gte;
        return db.enrollments
            .filter((e) => (e.progressAt && e.progressAt >= since) || (e.submittedAt && e.submittedAt >= since))
            .map((e) => ({ studentEmail: e.studentEmail }));
    }
    if (where?.enrolledAt) {
        return db.enrollments.filter((e) => e.enrolledAt >= where.enrolledAt.gte).map((e) => ({ enrolledAt: e.enrolledAt }));
    }
    return [...db.enrollments].sort((a, b) => b.enrolledAt - a.enrolledAt).slice(0, take)
        .map((e) => ({ id: e.id, studentName: e.studentName, enrolledAt: e.enrolledAt, batch: { course: { title: e.course } } }));
};
prisma.enrollment.count = async ({ where }) =>
    db.enrollments.filter((e) => e.enrollmentStatus === where.enrollmentStatus && e.courseAccess === where.courseAccess).length;
prisma.assessmentSubmission.count = async ({ where }) => db.submissions.filter((s) => s.status === where.status).length;
prisma.assessmentSubmission.findMany = async ({ where, take }) =>
    db.submissions.filter((s) => where.status.in.includes(s.status)).sort((a, b) => b.submittedAt - a.submittedAt).slice(0, take)
        .map((s) => ({ id: s.id, status: s.status, submittedAt: s.submittedAt, assessment: { title: s.title }, enrollment: { studentName: s.studentName } }));
prisma.user.count = async ({ where }) =>
    db.users.filter((u) => u.role.toLowerCase() === where.role.equals.toLowerCase() && u.status === where.status).length;

test.after(() => {
    prisma.payment.aggregate = saved.paymentAggregate;
    prisma.payment.findMany = saved.paymentFindMany;
    prisma.enrollment.findMany = saved.enrollmentFindMany;
    prisma.enrollment.count = saved.enrollmentCount;
    prisma.assessmentSubmission.count = saved.submissionCount;
    prisma.assessmentSubmission.findMany = saved.submissionFindMany;
    prisma.user.count = saved.userCount;
});

// ---------------- HTTP helpers ----------------
const token = (role) => jwt.sign({ id: 1, email: `${role}@x.com`, role }, getTokenSecret(), { algorithm: TOKEN_ALGORITHM });

function withServer(fn) {
    const app = express();
    app.use("/api/dashboard", dashboardRoutes);
    const server = http.createServer(app);
    return new Promise((resolve, reject) => {
        server.listen(0, "127.0.0.1", () => {
            const base = `http://127.0.0.1:${server.address().port}/api/dashboard`;
            fn(base).then(() => server.close(resolve)).catch((e) => server.close(() => reject(e)));
        });
    });
}

const get = (url, role = "Admin") =>
    fetch(url, { headers: role ? { Authorization: `Bearer ${token(role)}` } : {} });

// ---------------- service ----------------

test("TC-DASH-01: revenue MTD sums only captured payments this month, in rupees", async () => {
    const r = await dashboardService.getRevenueMtd(NOW);
    assert.equal(r.amount, 1498);
    assert.equal(r.payments, 2);
    assert.equal(r.currency, "INR");
});

test("TC-DASH-02: revenue MTD with no payments is 0 and change is null (no divide by zero)", async () => {
    const keep = db.payments;
    db.payments = [];
    const r = await dashboardService.getRevenueMtd(NOW);
    assert.equal(r.amount, 0);
    assert.equal(r.payments, 0);
    assert.equal(r.changePercent, null);
    db.payments = keep;
});

test("TC-DASH-03: percent change is rounded to one decimal", () => {
    const { percentChange } = dashboardService._internal;
    assert.equal(percentChange(150, 100), 50);
    assert.equal(percentChange(1, 3), -66.7);
    assert.equal(percentChange(5, 0), null);
});

test("TC-DASH-04: active learners counts unique emails (case-insensitive) in the window", async () => {
    const r = await dashboardService.getActiveLearners({ days: 30, now: NOW });
    assert.equal(r.count, 2); // a@x.com and b@x.com (B@x.com is the same learner)
    assert.equal(r.totalLearners, 2); // active Learner accounts only
    assert.equal(r.windowDays, 30);
});

test("TC-DASH-05: a 1-day window excludes older activity", async () => {
    const r = await dashboardService.getActiveLearners({ days: 1, now: NOW });
    assert.equal(r.count, 0);
});

test("TC-DASH-06: pending approvals = locked enrollments + ungraded submissions", async () => {
    const r = await dashboardService.getPendingApprovals();
    assert.deepEqual(r, { count: 3, enrollments: 1, submissions: 2 });
});

test("TC-DASH-07: enrollment trend has one zero-filled point per day, oldest first", async () => {
    const r = await dashboardService.getEnrollmentTrend({ days: 7, now: NOW });
    assert.equal(r.points.length, 7);
    assert.equal(r.total, 2);
    assert.equal(r.points.reduce((s, p) => s + p.count, 0), 2);
    assert.ok(r.points[0].date < r.points[6].date);
    assert.equal(r.points[6].date, dashboardService._internal.dayKey(NOW));
});

test("TC-DASH-08: recent activity merges sources, newest first, and respects the limit", async () => {
    const items = await dashboardService.getRecentActivity({ limit: 4 });
    assert.equal(items.length, 4);
    for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].at >= items[i].at);
    const types = new Set(items.map((i) => i.type));
    assert.ok(types.has("PAYMENT") && types.has("ENROLLMENT") && types.has("SUBMISSION"));
    assert.ok(items.find((i) => i.type === "PAYMENT").message.includes("₹999.00"));
});

test("TC-DASH-09: recent activity never includes failed payments", async () => {
    const items = await dashboardService.getRecentActivity({ limit: 50 });
    assert.ok(!items.some((i) => i.message.includes("₹100.00")));
});

// ---------------- HTTP + access control ----------------

test("TC-DASH-10: all 5 endpoints return 200 with data for an admin", async () => {
    await withServer(async (base) => {
        for (const path of ["revenue-mtd", "active-learners", "pending-approvals", "enrollment-trend", "recent-activity"]) {
            const res = await get(`${base}/${path}`);
            assert.equal(res.status, 200, path);
            const body = await res.json();
            assert.equal(body.success, true, path);
            assert.ok(body.data !== undefined, path);
        }
    });
});

test("TC-DASH-11: no token returns 401", async () => {
    await withServer(async (base) => {
        assert.equal((await get(`${base}/revenue-mtd`, null)).status, 401);
    });
});

test("TC-DASH-12: learner, instructor and TA get 403", async () => {
    await withServer(async (base) => {
        for (const role of ["Learner", "Instructor", "TA"]) {
            assert.equal((await get(`${base}/revenue-mtd`, role)).status, 403, role);
        }
    });
});

test("TC-DASH-13: invalid query values return 400 with the field name", async () => {
    await withServer(async (base) => {
        for (const url of ["enrollment-trend?days=3", "enrollment-trend?days=abc", "active-learners?days=0", "recent-activity?limit=51"]) {
            const res = await get(`${base}/${url}`);
            assert.equal(res.status, 400, url);
            const body = await res.json();
            assert.equal(body.code, "VALIDATION_ERROR", url);
            assert.ok(body.field, url);
        }
    });
});

test("TC-DASH-14: boundary values are accepted (days=7/365, limit=1/50)", async () => {
    await withServer(async (base) => {
        for (const url of ["enrollment-trend?days=7", "enrollment-trend?days=365", "recent-activity?limit=1", "recent-activity?limit=50"]) {
            assert.equal((await get(`${base}/${url}`)).status, 200, url);
        }
        const body = await (await get(`${base}/recent-activity?limit=1`)).json();
        assert.equal(body.data.length, 1);
    });
});

test("TC-DASH-15: a database error returns a clean 500 without internal details", async () => {
    await withServer(async (base) => {
        failNext = true;
        const res = await get(`${base}/revenue-mtd`);
        assert.equal(res.status, 500);
        const body = await res.json();
        assert.equal(body.code, "DASHBOARD_ERROR");
        assert.ok(!JSON.stringify(body).includes("db down"));
    });
});
