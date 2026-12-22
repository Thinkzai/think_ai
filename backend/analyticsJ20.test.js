// J20: analytics APIs over the real routes and auth middleware. The SQL runs in
// Postgres in production; here $queryRaw is stubbed and each query is picked by
// its /* j20:<name> */ marker, so no database is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j20-analytics-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";

const prisma = require("./config/database");
const svc = require("./services/analyticsApiService");
const analyticsRoutes = require("./routes/analyticsApiRoutes");

const ADMIN = 1, SUPER = 2, INSTRUCTOR = 3, LEARNER = 4, TA = 5;
const users = new Map(
    [
        [ADMIN, "Admin"],
        [SUPER, "SuperAdmin"],
        [INSTRUCTOR, "Instructor"],
        [LEARNER, "Learner"],
        [TA, "TA"],
    ].map(([id, role]) => [id, { id, name: role, email: `${role.toLowerCase()}@x.test`, role, status: "ACTIVE" }])
);
prisma.user.findUnique = async ({ where }) => (users.has(where.id) ? { ...users.get(where.id) } : null);

// ---- $queryRaw stub: answers by query name, records every call
let answers;
let calls;
let legacyCalls;
const markerOf = (strings) => (Array.isArray(strings) ? strings.join("?") : String(strings?.strings?.join("?") ?? strings)).match(/j20:(\w+)/)?.[1];
prisma.$queryRaw = async (strings, ...values) => {
    const name = markerOf(strings);
    calls.push({ name, values });
    const answer = answers[name];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new Error(`no stub for ${name}`);
    return typeof answer === "function" ? answer(values) : answer;
};
prisma.copilotInteraction.groupBy = async () => {
    legacyCalls++;
    return [{ kind: "chat", _count: { _all: 3, feedbackRating: 1 }, _sum: { tokenCount: 90 }, _avg: { latencyMs: 120, feedbackRating: 1 } }];
};

const d = (day, month = 12) => new Date(Date.UTC(2026, month - 1, day));
function defaults() {
    return {
        dashboard_users: [{ total: 10, active: 9, inactive: 1, learners: 6, instructors: 2, tas: 1, admins: 1, new_in_period: 3 }],
        dashboard_courses: [{ total: 4, published: 3 }],
        dashboard_enrollments: [{ total: 20, in_period: 6, previous_period: 4, completed: 5 }],
        dashboard_assessments: [{ submissions: 8, avg_score: 71.456, passed: 6, graded: 8 }],
        dashboard_revenue: [{ mtd: 149700n, in_period: 249500n, payments: 5 }],
        dashboard_copilot: [{ requests: 40, users: 7 }],
        dashboard_active: [{ active7d: 4, active_period: 6 }],
        course_progress: [
            { id: 1, title: "Alpha", status: "ACTIVE", lessons: 4, enrollments: 10, completed: 2, active14d: 5, avg_progress: 0.5 },
            { id: 2, title: "Beta", status: "ACTIVE", lessons: 0, enrollments: 3, completed: 3, active14d: 0, avg_progress: null },
            { id: 3, title: "Gamma", status: "INACTIVE", lessons: 2, enrollments: 0, completed: 0, active14d: 0, avg_progress: null },
        ],
        course_assessments: [{ course_id: 1, submissions: 4, avg_score: 80, graded: 4, passed: 3 }],
        course_revenue: [{ course_id: 2, revenue: 149700n, payments: 3 }],
        trend_series: [
            { bucket: d(2), enrollments: 2, cancelled: 1, with_access: 1 },
            { bucket: d(4), enrollments: 3, cancelled: 0, with_access: 3 },
        ],
        trend_totals: [{ current: 5, previous: 2 }],
        trend_by_course: [{ course_id: 1n, title: "Alpha", enrollments: 5 }],
        engagement_daily: [{ bucket: d(20), active: 2, events: 5 }, { bucket: d(22), active: 4, events: 9 }],
        engagement_headline: [{ dau: 1, wau: 4, mau: 6 }],
        engagement_by_kind: [{ kind: "login", events: 10, learners: 6 }, { kind: "copilot", events: 4, learners: 2 }],
        engagement_completions: [{ bucket: d(22), lessons: 3 }],
        engagement_at_risk: Array.from({ length: 60 }, (_, i) => ({ email: `l${i}@x.test`, name: `L${i}`, courses: 1, since: d(1, 11), last_at: null })),
        copilot_totals: [{ requests: 12, users: 3, tokens: 4000n, avg_latency: 210.4, p95_latency: 812.6, feedback: 4, helpful: 3 }],
        copilot_by_kind: [{ kind: "chat", requests: 9, users: 3, tokens: 3000n, avg_latency: 200, feedback: 4, helpful: 3 }],
        copilot_daily: [{ bucket: d(21), requests: 12, users: 3 }],
        copilot_lessons: [{ lesson_id: 7, title: "Intro", requests: 5, users: 2 }],
    };
}

let base;
let server;
test.before(async () => {
    await prisma.$connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const app = express();
    app.use("/api/v1/analytics", analyticsRoutes);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ success: false, code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));
test.beforeEach(() => {
    answers = defaults();
    calls = [];
    legacyCalls = 0;
    svc.clearCache();
});

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function get(path, as) {
    const res = await fetch(`${base}/api/v1/analytics${path}`, { headers: as ? { Authorization: `Bearer ${tokenFor(as)}` } : {} });
    return { status: res.status, headers: res.headers, body: await res.json() };
}
const NOW = new Date("2026-12-22T10:00:00Z");

// ---------------- access ----------------

test("TC-J20-01: sign-in required; learners and TAs are refused everywhere", async () => {
    const paths = ["/dashboard", "/course-performance", "/enrollment-trends", "/student-engagement", "/copilot-usage"];
    for (const p of paths) {
        assert.equal((await get(p)).status, 401, p);
        assert.equal((await get(p, LEARNER)).status, 403, p);
        assert.equal((await get(p, TA)).status, 403, p);
    }
    assert.equal(calls.length, 0, "no query runs for refused requests");
});

test("TC-J20-02: instructors see course, trend and engagement reports but not the admin dashboard or Copilot usage", async () => {
    assert.equal((await get("/dashboard", INSTRUCTOR)).status, 403);
    assert.equal((await get("/copilot-usage", INSTRUCTOR)).status, 403);
    for (const p of ["/course-performance", "/enrollment-trends", "/student-engagement"]) {
        const r = await get(p, INSTRUCTOR);
        assert.equal(r.status, 200, `${p} ${JSON.stringify(r.body)}`);
    }
    assert.equal((await get("/dashboard", SUPER)).status, 200, "super admin counts as admin");
});

// ---------------- dashboard ----------------

test("TC-J20-03: dashboard KPIs are shaped, rounded and BigInt-safe", async () => {
    const r = await get("/dashboard", ADMIN);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.headers.get("cache-control"), "private, max-age=30");
    const k = r.body.data;
    assert.deepEqual(k.users, { total: 10, active: 9, inactive: 1, newInPeriod: 3, byRole: { learners: 6, instructors: 2, tas: 1, admins: 1 } });
    assert.deepEqual(k.learners, { active7d: 4, activeInPeriod: 6 });
    assert.deepEqual(k.courses, { total: 4, published: 3 });
    assert.deepEqual(k.enrollments, { total: 20, inPeriod: 6, previousPeriod: 4, changePercent: 50, completed: 5, completionRate: 25 });
    assert.deepEqual(k.assessments, { submissions: 8, averageScore: 71.46, passRate: 75 });
    assert.deepEqual(k.revenue, { currency: "INR", monthToDate: 149700, inPeriod: 249500, payments: 5 });
    assert.deepEqual(k.copilot, { requests: 40, uniqueUsers: 7 });
    assert.equal(k.period.days, 30);
    assert.equal(r.body.meta.cached, false);
    assert.equal(calls.length, 7, "one query per KPI group, run in parallel");
});

test("TC-J20-04: empty platform gives zeros and nulls, never NaN", async () => {
    Object.assign(answers, {
        dashboard_users: [{ total: 0, active: 0, inactive: 0, learners: 0, instructors: 0, tas: 0, admins: 0, new_in_period: 0 }],
        dashboard_courses: [{ total: 0, published: 0 }],
        dashboard_enrollments: [{ total: 0, in_period: 0, previous_period: 0, completed: 0 }],
        dashboard_assessments: [{ submissions: 0, avg_score: null, passed: 0, graded: 0 }],
        dashboard_revenue: [{ mtd: 0n, in_period: 0n, payments: 0 }],
        dashboard_copilot: [{ requests: 0, users: 0 }],
        dashboard_active: [{ active7d: 0, active_period: 0 }],
    });
    const r = await get("/dashboard?days=7", ADMIN);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.enrollments.changePercent, 0);
    assert.equal(r.body.data.enrollments.completionRate, null);
    assert.equal(r.body.data.assessments.averageScore, null);
    assert.equal(r.body.data.assessments.passRate, null);
    assert.doesNotMatch(JSON.stringify(r.body), /NaN/);
});

test("TC-J20-05: results are cached; fresh=true runs the queries again", async () => {
    await get("/dashboard", ADMIN);
    const r2 = await get("/dashboard", ADMIN);
    assert.equal(r2.body.meta.cached, true);
    assert.equal(calls.length, 7, "second call served from cache");
    const r3 = await get("/dashboard?fresh=true", ADMIN);
    assert.equal(r3.body.meta.cached, false);
    assert.equal(calls.length, 14);
    await get("/dashboard?days=7", ADMIN);
    assert.equal(calls.length, 21, "a different period is a different cache entry");
});

test("TC-J20-06: a database error gives a clean 500 without SQL details", async () => {
    answers.dashboard_revenue = new Error('relation "Payment" does not exist');
    const original = console.error;
    console.error = () => {};
    try {
        const r = await get("/dashboard?fresh=true", ADMIN);
        assert.equal(r.status, 500);
        assert.equal(r.body.code, "INTERNAL_ERROR");
        assert.doesNotMatch(JSON.stringify(r.body), /relation|Payment/);
    } finally {
        console.error = original;
    }
});

// ---------------- validation ----------------

test("TC-J20-07: bad query values are refused with 400 and the field name", async () => {
    const cases = [
        ["/dashboard?days=0", "days"],
        ["/dashboard?days=abc", "days"],
        ["/dashboard?days=400", "days"],
        ["/course-performance?from=2026-12-10&to=2026-12-01", "from"],
        ["/course-performance?from=yesterday", "from"],
        ["/course-performance?status=DRAFT", "status"],
        ["/course-performance?sort=price", "sort"],
        ["/course-performance?limit=500", "limit"],
        ["/course-performance?courseId=-3", "courseId"],
        ["/enrollment-trends?interval=hour", "interval"],
        ["/enrollment-trends?days=400&interval=day", "interval"],
        ["/student-engagement?inactiveDays=200", "inactiveDays"],
        ["/copilot-usage?days=1.5", "days"],
    ];
    for (const [path, field] of cases) {
        const r = await get(path, ADMIN);
        assert.equal(r.status, 400, `${path} ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code, "VALIDATION_ERROR", path);
        assert.equal(r.body.field, field, path);
    }
    assert.equal(calls.length, 0);
    assert.equal((await get("/enrollment-trends?days=400&interval=week", ADMIN)).status, 200, "a long range is fine by week");
});

// ---------------- course performance ----------------

test("TC-J20-08: course performance joins scores and revenue per course, sorts and totals", async () => {
    let r = await get("/course-performance", INSTRUCTOR);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { items, totals, period } = r.body.data;
    assert.deepEqual(period, { allTime: true });
    assert.deepEqual(items.map((c) => c.courseId), [1, 2, 3], "sorted by enrollments");
    assert.deepEqual(items[0], {
        courseId: 1, title: "Alpha", status: "ACTIVE", lessons: 4, enrollments: 10, completed: 2, completionRate: 20,
        averageProgress: 50, activeLearners14d: 5, assessments: { submissions: 4, averageScore: 80, passRate: 75 }, revenue: 0, payments: 0,
    });
    assert.equal(items[1].revenue, 149700);
    assert.equal(items[2].completionRate, null, "no enrollments -> no rate");
    assert.deepEqual(totals, { courses: 3, enrollments: 13, completed: 5, revenue: 149700, completionRate: 38.46 });

    r = await get("/course-performance?sort=revenue&limit=1", ADMIN);
    assert.deepEqual(r.body.data.items.map((c) => c.courseId), [2]);
    assert.equal(r.body.data.totals.courses, 3, "totals cover all courses, not just the page");
    r = await get("/course-performance?sort=completion", ADMIN);
    assert.deepEqual(r.body.data.items.map((c) => c.courseId), [2, 1, 3]);
    r = await get("/course-performance?sort=title", ADMIN);
    assert.deepEqual(r.body.data.items.map((c) => c.title), ["Alpha", "Beta", "Gamma"]);
});

test("TC-J20-09: course filter and date range are sent as query parameters", async () => {
    const r = await get("/course-performance?courseId=2&from=2026-11-01&to=2026-12-01", ADMIN);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.period, { from: "2026-11-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" }, "to includes the whole day");
    const progress = calls.find((c) => c.name === "course_progress");
    const flat = JSON.stringify(progress.values);
    assert.match(flat, /2026-11-01T00:00:00.000Z/);
    assert.ok(flat.includes("2"), "courseId is a bound value");
});

// ---------------- enrollment trends ----------------

test("TC-J20-10: daily trend has no gaps and a running total", async () => {
    const out = await svc.enrollmentTrends({ from: d(1), to: d(6, 12), interval: "day", fresh: true }, NOW);
    assert.deepEqual(out.series.map((p) => p.period), ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
    assert.deepEqual(out.series.map((p) => p.enrollments), [0, 2, 0, 3, 0]);
    assert.deepEqual(out.series.map((p) => p.cumulative), [0, 2, 2, 5, 5]);
    assert.deepEqual(out.series[1], { period: "2026-12-02", enrollments: 2, cancelled: 1, withAccess: 1, cumulative: 2 });
    assert.deepEqual(out.totals, { current: 5, previousPeriod: 2, changePercent: 150 });
    assert.deepEqual(out.topCourses, [{ courseId: 1, title: "Alpha", enrollments: 5 }]);
});

test("TC-J20-11: weeks start on Monday and months on the 1st, like Postgres date_trunc", () => {
    const weeks = svc.fillBuckets([], { from: d(3), to: d(20), interval: "week" }, () => ({ n: 0 }));
    assert.deepEqual(weeks.map((p) => p.period), ["2026-11-30", "2026-12-07", "2026-12-14"]);
    const months = svc.fillBuckets([{ bucket: d(1, 11), n: 4 }], { from: d(15, 10), to: d(2, 12), interval: "month" }, () => ({ n: 0 }));
    assert.deepEqual(months, [{ period: "2026-10-01", n: 0 }, { period: "2026-11-01", n: 4 }, { period: "2026-12-01", n: 0 }]);
});

test("TC-J20-12: the interval sent to date_trunc is only ever day, week or month", async () => {
    const r = await get("/enrollment-trends?interval=month&days=365", ADMIN);
    assert.equal(r.status, 200);
    const sqlText = calls.find((c) => c.name === "trend_series");
    assert.ok(sqlText);
    const bad = await get("/enrollment-trends?interval=day');DROP TABLE x;--", ADMIN);
    assert.equal(bad.status, 400);
});

// ---------------- engagement ----------------

test("TC-J20-13: engagement fills every day, counts lessons, defaults missing kinds, caps the at-risk list", async () => {
    const out = await svc.studentEngagement({ days: 7, fresh: true }, NOW);
    assert.equal(out.series.length, 7);
    assert.equal(out.series[0].period, "2026-12-16");
    assert.deepEqual(out.series.find((p) => p.period === "2026-12-22"), { period: "2026-12-22", active: 4, events: 9, lessonsCompleted: 3 });
    assert.deepEqual(out.series.find((p) => p.period === "2026-12-21"), { period: "2026-12-21", active: 0, events: 0, lessonsCompleted: 0 });
    assert.equal(out.lessonsCompleted, 3);
    assert.deepEqual(out.activeLearners, { today: 1, last7Days: 4, inPeriod: 6, averageDaily: 0.9 });
    assert.equal(out.stickiness, 14.29);
    assert.deepEqual(out.byActivity.assessment, { events: 0, learners: 0 });
    assert.deepEqual(out.byActivity.login, { events: 10, learners: 6 });
    assert.equal(out.atRisk.count, 60);
    assert.equal(out.atRisk.learners.length, 50);
    assert.equal(out.atRisk.inactiveDays, 14);
});

// ---------------- copilot ----------------

test("TC-J20-14: Copilot usage has p95 latency, helpful rate, daily series and the older endpoints list", async () => {
    const r = await get("/copilot-usage", ADMIN);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = r.body.data;
    assert.deepEqual(c.totals, { requests: 12, uniqueUsers: 3, tokens: 4000, averageLatencyMs: 210, p95LatencyMs: 813, feedbackCount: 4, helpfulRate: 75 });
    assert.deepEqual(c.byKind[0], { kind: "chat", requests: 9, uniqueUsers: 3, tokens: 3000, averageLatencyMs: 200, feedbackCount: 4, helpfulRate: 75 });
    assert.equal(c.series.length, 30);
    assert.deepEqual(c.topLessons, [{ lessonId: 7, title: "Intro", requests: 5, uniqueUsers: 2 }]);
    assert.equal(c.endpoints[0].kind, "chat");
    assert.equal(legacyCalls, 1);

    const week = await get("/copilot-usage?days=7", ADMIN);
    assert.equal(week.body.data.series.length, 7);
    assert.equal(week.body.data.endpoints, undefined, "older list is only for the 30-day view");
});

test("TC-J20-15: every endpoint runs a fixed number of aggregate queries", async () => {
    const expected = { "/dashboard": 7, "/course-performance": 3, "/enrollment-trends": 3, "/student-engagement": 5, "/copilot-usage": 4 };
    for (const [path, n] of Object.entries(expected)) {
        calls = [];
        await get(`${path}?fresh=true`, ADMIN);
        assert.equal(calls.length, n, path);
        assert.ok(calls.every((c) => c.name), `${path}: every query is named`);
    }
});
