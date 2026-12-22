// J20: analytics APIs. Every number is aggregated inside Postgres (GROUP BY,
// COUNT ... FILTER, date_trunc) so no table is loaded into Node, and each
// endpoint runs a fixed, small number of queries. Results are cached for a
// short time because dashboards poll.
//
// Definitions used everywhere:
//   active enrollment  = enrollmentStatus not CANCELLED / DROPPED
//   completed          = all lessons of the course completed, or status COMPLETED
//   revenue            = captured payments minus refunds (smallest unit, paise)
//   learner activity   = sign-in, lesson progress, assessment submission or
//                        Copilot question by a non-staff account
const { Prisma } = require("@prisma/client");
const prisma = require("../config/database");
const { copilotUsage: legacyCopilotUsage } = require("./copilot/interactionAnalytics");

const DAY_MS = 86400000;
const INACTIVE_STATUSES = ["CANCELLED", "DROPPED"];
const STAFF_ROLES = ["admin", "superadmin", "instructor", "ta"];
const CACHE_MS = Number(process.env.ANALYTICS_CACHE_MS ?? 60000);

// ---------------------------------------------------------------- helpers

const cache = new Map();
async function cached(key, fresh, compute) {
    const hit = cache.get(key);
    if (!fresh && hit && hit.expires > Date.now()) return { ...hit.value, cached: true };
    const value = await compute();
    if (CACHE_MS > 0) cache.set(key, { value, expires: Date.now() + CACHE_MS });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return { ...value, cached: false };
}
const clearCache = () => cache.clear();

const num = (v) => (v === null || v === undefined ? 0 : Number(v));
const round = (v, d = 2) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);
const pct = (part, whole) => (whole ? round((part / whole) * 100) : null);
const change = (current, previous) => (previous ? round(((current - previous) / previous) * 100, 1) : current ? null : 0);
const startOfDayUtc = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

/** Default window: the last `days` whole days up to now. */
function window({ from, to, days = 30 }, now = new Date()) {
    const end = to ? new Date(to) : now;
    const start = from ? new Date(from) : new Date(startOfDayUtc(end).getTime() - (days - 1) * DAY_MS);
    return { from: start, to: end, days: Math.max(1, Math.ceil((end - start) / DAY_MS)) };
}

/** Fills empty buckets with zeros so charts have no gaps. */
function fillBuckets(rows, { from, to, interval }, makeEmpty) {
    const byKey = new Map(rows.map((r) => [dayKey(r.bucket), r]));
    const out = [];
    const cursor = truncate(from, interval);
    while (cursor < to) {
        const key = dayKey(cursor);
        out.push({ period: key, ...(byKey.has(key) ? byKey.get(key) : makeEmpty()), bucket: undefined });
        if (interval === "day") cursor.setUTCDate(cursor.getUTCDate() + 1);
        else if (interval === "week") cursor.setUTCDate(cursor.getUTCDate() + 7);
        else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return out.map(({ bucket, ...rest }) => rest);
}
function truncate(date, interval) {
    const d = startOfDayUtc(new Date(date));
    if (interval === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Monday, like Postgres
    if (interval === "month") d.setUTCDate(1);
    return d;
}

// Learner activity events (one row per action), restricted to non-staff accounts.
const activitySql = (since, until) => Prisma.sql`
    WITH staff AS (SELECT lower(email) AS who FROM "User" WHERE lower(role) IN (${Prisma.join(STAFF_ROLES)})),
    ev AS (
        SELECT lower(u.email) AS who, t."createdAt" AS at, 'login' AS kind
          FROM "AuthToken" t JOIN "User" u ON u.id = t."userId"
         WHERE t.type = 'REFRESH' AND t."createdAt" >= ${since} AND t."createdAt" < ${until}
        UNION ALL
        SELECT lower(e."studentEmail"), lp."updatedAt", 'lesson'
          FROM "LessonProgress" lp JOIN "Enrollment" e ON e.id = lp."enrollmentId"
         WHERE lp."updatedAt" >= ${since} AND lp."updatedAt" < ${until}
        UNION ALL
        SELECT lower(e."studentEmail"), s."submittedAt", 'assessment'
          FROM "AssessmentSubmission" s JOIN "Enrollment" e ON e.id = s."enrollmentId"
         WHERE s."submittedAt" >= ${since} AND s."submittedAt" < ${until}
        UNION ALL
        SELECT lower(u.email), ci."createdAt", 'copilot'
          FROM "CopilotInteraction" ci JOIN "User" u ON u.id = ci."userId"
         WHERE ci."createdAt" >= ${since} AND ci."createdAt" < ${until}
    ),
    learner_ev AS (SELECT * FROM ev WHERE who NOT IN (SELECT who FROM staff))`;

// ---------------------------------------------------------------- dashboard

async function dashboard({ days = 30, fresh = false } = {}, now = new Date()) {
    return cached(`dashboard:${days}`, fresh, async () => {
        const w = window({ days }, now);
        const prevFrom = new Date(w.from.getTime() - (w.to - w.from));
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const since7 = new Date(now.getTime() - 7 * DAY_MS);

        const [[users], [courses], [enroll], [subs], [rev], [copilot], [active]] = await Promise.all([
            prisma.$queryRaw`/* j20:dashboard_users */
                SELECT COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
                       COUNT(*) FILTER (WHERE status = 'INACTIVE')::int AS inactive,
                       COUNT(*) FILTER (WHERE lower(role) = 'learner')::int AS learners,
                       COUNT(*) FILTER (WHERE lower(role) = 'instructor')::int AS instructors,
                       COUNT(*) FILTER (WHERE lower(role) = 'ta')::int AS tas,
                       COUNT(*) FILTER (WHERE lower(role) IN ('admin', 'superadmin'))::int AS admins,
                       COUNT(*) FILTER (WHERE "createdAt" >= ${w.from})::int AS new_in_period
                  FROM "User"`,
            prisma.$queryRaw`/* j20:dashboard_courses */
                SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS published FROM "Course"`,
            prisma.$queryRaw`/* j20:dashboard_enrollments */
                WITH lessons AS (
                    SELECT m."courseId", COUNT(l.id)::int AS total FROM "Module" m JOIN "Lesson" l ON l."moduleId" = m.id GROUP BY m."courseId"),
                enr AS (
                    SELECT e.id, e."enrollmentStatus", e."enrolledAt", b."courseId" FROM "Enrollment" e JOIN "Batch" b ON b.id = e."batchId"
                     WHERE e."enrollmentStatus" NOT IN (${Prisma.join(INACTIVE_STATUSES)})),
                done AS (
                    SELECT lp."enrollmentId", COUNT(*)::int AS n FROM "LessonProgress" lp WHERE lp.completed GROUP BY lp."enrollmentId")
                SELECT COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE enr."enrolledAt" >= ${w.from} AND enr."enrolledAt" < ${w.to})::int AS in_period,
                       COUNT(*) FILTER (WHERE enr."enrolledAt" >= ${prevFrom} AND enr."enrolledAt" < ${w.from})::int AS previous_period,
                       COUNT(*) FILTER (WHERE enr."enrollmentStatus" = 'COMPLETED' OR (ls.total > 0 AND COALESCE(d.n, 0) >= ls.total))::int AS completed
                  FROM enr LEFT JOIN lessons ls ON ls."courseId" = enr."courseId" LEFT JOIN done d ON d."enrollmentId" = enr.id`,
            prisma.$queryRaw`/* j20:dashboard_assessments */
                SELECT COUNT(*)::int AS submissions,
                       AVG(s.percentage)::float AS avg_score,
                       COUNT(*) FILTER (WHERE s.percentage >= a."passPercentage")::int AS passed,
                       COUNT(s.percentage)::int AS graded
                  FROM "AssessmentSubmission" s JOIN "Assessment" a ON a.id = s."assessmentId"
                 WHERE s."submittedAt" >= ${w.from} AND s."submittedAt" < ${w.to}`,
            prisma.$queryRaw`/* j20:dashboard_revenue */
                SELECT COALESCE(SUM(amount - "refundedAmount") FILTER (WHERE "createdAt" >= ${monthStart}), 0)::bigint AS mtd,
                       COALESCE(SUM(amount - "refundedAmount") FILTER (WHERE "createdAt" >= ${w.from} AND "createdAt" < ${w.to}), 0)::bigint AS in_period,
                       COUNT(*) FILTER (WHERE "createdAt" >= ${w.from} AND "createdAt" < ${w.to})::int AS payments
                  FROM "Payment" WHERE status IN ('CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED')`,
            prisma.$queryRaw`/* j20:dashboard_copilot */
                SELECT COUNT(*)::int AS requests, COUNT(DISTINCT "userId")::int AS users
                  FROM "CopilotInteraction" WHERE "createdAt" >= ${w.from} AND "createdAt" < ${w.to}`,
            prisma.$queryRaw`/* j20:dashboard_active */
                ${activitySql(w.from, w.to)}
                SELECT COUNT(DISTINCT who) FILTER (WHERE at >= ${since7})::int AS active7d,
                       COUNT(DISTINCT who)::int AS active_period
                  FROM learner_ev`,
        ]);
        return {
            period: { from: w.from.toISOString(), to: w.to.toISOString(), days: w.days },
            users: {
                total: users.total,
                active: users.active,
                inactive: users.inactive,
                newInPeriod: users.new_in_period,
                byRole: { learners: users.learners, instructors: users.instructors, tas: users.tas, admins: users.admins },
            },
            learners: { active7d: active.active7d, activeInPeriod: active.active_period },
            courses: { total: courses.total, published: courses.published },
            enrollments: {
                total: enroll.total,
                inPeriod: enroll.in_period,
                previousPeriod: enroll.previous_period,
                changePercent: change(enroll.in_period, enroll.previous_period),
                completed: enroll.completed,
                completionRate: pct(enroll.completed, enroll.total),
            },
            assessments: { submissions: subs.submissions, averageScore: round(subs.avg_score), passRate: pct(subs.passed, subs.graded) },
            revenue: { currency: "INR", monthToDate: num(rev.mtd), inPeriod: num(rev.in_period), payments: rev.payments },
            copilot: { requests: copilot.requests, uniqueUsers: copilot.users },
        };
    });
}

// ---------------------------------------------------------------- course performance

async function coursePerformance({ from, to, courseId, status, sort = "enrollments", limit = 50, fresh = false } = {}, now = new Date()) {
    const w = window({ from, to, days: 3650 }, now); // all time unless a range is given
    const key = `course:${w.from.toISOString()}:${w.to.toISOString()}:${courseId || ""}:${status || ""}:${sort}:${limit}`;
    return cached(key, fresh, async () => {
        const courseFilter = courseId ? Prisma.sql`AND c.id = ${courseId}` : Prisma.empty;
        const statusFilter = status ? Prisma.sql`AND c.status = ${status}` : Prisma.empty;
        const enrCourse = courseId ? Prisma.sql`AND b."courseId" = ${courseId}` : Prisma.empty;
        const active14 = new Date(now.getTime() - 14 * DAY_MS);
        const [courses, assessments, revenue] = await Promise.all([
            prisma.$queryRaw`/* j20:course_progress */
                WITH lessons AS (
                    SELECT m."courseId", COUNT(l.id)::int AS total FROM "Module" m JOIN "Lesson" l ON l."moduleId" = m.id GROUP BY m."courseId"),
                enr AS (
                    SELECT e.id, e."enrollmentStatus", b."courseId" FROM "Enrollment" e JOIN "Batch" b ON b.id = e."batchId"
                     WHERE e."enrollmentStatus" NOT IN (${Prisma.join(INACTIVE_STATUSES)})
                       AND e."enrolledAt" >= ${w.from} AND e."enrolledAt" < ${w.to} ${enrCourse}),
                prog AS (
                    SELECT lp."enrollmentId", COUNT(*) FILTER (WHERE lp.completed)::int AS done, MAX(lp."updatedAt") AS last_at
                      FROM "LessonProgress" lp JOIN enr ON enr.id = lp."enrollmentId" GROUP BY lp."enrollmentId")
                SELECT c.id, c.title, c.status, COALESCE(ls.total, 0)::int AS lessons,
                       COUNT(enr.id)::int AS enrollments,
                       COUNT(enr.id) FILTER (WHERE enr."enrollmentStatus" = 'COMPLETED' OR (ls.total > 0 AND COALESCE(p.done, 0) >= ls.total))::int AS completed,
                       COUNT(enr.id) FILTER (WHERE p.last_at >= ${active14})::int AS active14d,
                       AVG(CASE WHEN ls.total > 0 AND enr.id IS NOT NULL THEN LEAST(COALESCE(p.done, 0)::float / ls.total, 1) END)::float AS avg_progress
                  FROM "Course" c
                  LEFT JOIN lessons ls ON ls."courseId" = c.id
                  LEFT JOIN enr ON enr."courseId" = c.id
                  LEFT JOIN prog p ON p."enrollmentId" = enr.id
                 WHERE TRUE ${courseFilter} ${statusFilter}
                 GROUP BY c.id, c.title, c.status, ls.total`,
            prisma.$queryRaw`/* j20:course_assessments */
                SELECT b."courseId" AS course_id, COUNT(*)::int AS submissions, AVG(s.percentage)::float AS avg_score,
                       COUNT(s.percentage)::int AS graded,
                       COUNT(*) FILTER (WHERE s.percentage >= a."passPercentage")::int AS passed
                  FROM "AssessmentSubmission" s
                  JOIN "Assessment" a ON a.id = s."assessmentId"
                  JOIN "Enrollment" e ON e.id = s."enrollmentId"
                  JOIN "Batch" b ON b.id = e."batchId"
                 WHERE e."enrolledAt" >= ${w.from} AND e."enrolledAt" < ${w.to} ${enrCourse}
                 GROUP BY b."courseId"`,
            prisma.$queryRaw`/* j20:course_revenue */
                SELECT "courseId" AS course_id, COALESCE(SUM(amount - "refundedAmount"), 0)::bigint AS revenue, COUNT(*)::int AS payments
                  FROM "Payment"
                 WHERE status IN ('CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED') AND "courseId" IS NOT NULL
                   AND "createdAt" >= ${w.from} AND "createdAt" < ${w.to} ${courseId ? Prisma.sql`AND "courseId" = ${courseId}` : Prisma.empty}
                 GROUP BY "courseId"`,
        ]);
        const aByCourse = new Map(assessments.map((r) => [Number(r.course_id), r]));
        const rByCourse = new Map(revenue.map((r) => [Number(r.course_id), r]));
        let items = courses.map((c) => {
            const a = aByCourse.get(c.id) || {};
            const r = rByCourse.get(c.id) || {};
            return {
                courseId: c.id,
                title: c.title,
                status: c.status,
                lessons: c.lessons,
                enrollments: c.enrollments,
                completed: c.completed,
                completionRate: pct(c.completed, c.enrollments),
                averageProgress: c.avg_progress === null ? null : round(c.avg_progress * 100),
                activeLearners14d: c.active14d,
                assessments: { submissions: num(a.submissions), averageScore: round(a.avg_score), passRate: pct(num(a.passed), num(a.graded)) },
                revenue: num(r.revenue),
                payments: num(r.payments),
            };
        });
        const sorters = {
            enrollments: (x, y) => y.enrollments - x.enrollments,
            completion: (x, y) => (y.completionRate ?? -1) - (x.completionRate ?? -1),
            score: (x, y) => (y.assessments.averageScore ?? -1) - (x.assessments.averageScore ?? -1),
            revenue: (x, y) => y.revenue - x.revenue,
            title: (x, y) => x.title.localeCompare(y.title),
        };
        items.sort((x, y) => sorters[sort](x, y) || x.courseId - y.courseId);
        const totals = items.reduce(
            (t, c) => ({ enrollments: t.enrollments + c.enrollments, completed: t.completed + c.completed, revenue: t.revenue + c.revenue }),
            { enrollments: 0, completed: 0, revenue: 0 }
        );
        items = items.slice(0, limit);
        return {
            period: from || to ? { from: w.from.toISOString(), to: w.to.toISOString() } : { allTime: true },
            totals: { courses: courses.length, ...totals, completionRate: pct(totals.completed, totals.enrollments) },
            items,
        };
    });
}

// ---------------------------------------------------------------- enrollment trends

async function enrollmentTrends({ from, to, days = 30, interval = "day", courseId, fresh = false } = {}, now = new Date()) {
    const w = window({ from, to, days }, now);
    const key = `trend:${w.from.toISOString()}:${w.to.toISOString()}:${interval}:${courseId || ""}`;
    return cached(key, fresh, async () => {
        const unit = Prisma.raw(`'${interval}'`); // whitelisted by the controller: day | week | month
        const prevFrom = new Date(w.from.getTime() - (w.to - w.from));
        const courseFilter = courseId ? Prisma.sql`AND b."courseId" = ${courseId}` : Prisma.empty;
        const [series, [totals], byCourse] = await Promise.all([
            prisma.$queryRaw`/* j20:trend_series */
                SELECT date_trunc(${unit}, e."enrolledAt") AS bucket,
                       COUNT(*)::int AS enrollments,
                       COUNT(*) FILTER (WHERE e."enrollmentStatus" IN (${Prisma.join(INACTIVE_STATUSES)}))::int AS cancelled,
                       COUNT(*) FILTER (WHERE e."courseAccess")::int AS with_access
                  FROM "Enrollment" e JOIN "Batch" b ON b.id = e."batchId"
                 WHERE e."enrolledAt" >= ${w.from} AND e."enrolledAt" < ${w.to} ${courseFilter}
                 GROUP BY 1 ORDER BY 1`,
            prisma.$queryRaw`/* j20:trend_totals */
                SELECT COUNT(*) FILTER (WHERE e."enrolledAt" >= ${w.from})::int AS current,
                       COUNT(*) FILTER (WHERE e."enrolledAt" < ${w.from})::int AS previous
                  FROM "Enrollment" e JOIN "Batch" b ON b.id = e."batchId"
                 WHERE e."enrolledAt" >= ${prevFrom} AND e."enrolledAt" < ${w.to} ${courseFilter}`,
            prisma.$queryRaw`/* j20:trend_by_course */
                SELECT b."courseId" AS course_id, c.title, COUNT(*)::int AS enrollments
                  FROM "Enrollment" e JOIN "Batch" b ON b.id = e."batchId" JOIN "Course" c ON c.id = b."courseId"
                 WHERE e."enrolledAt" >= ${w.from} AND e."enrolledAt" < ${w.to} ${courseFilter}
                 GROUP BY b."courseId", c.title ORDER BY enrollments DESC, b."courseId" LIMIT 10`,
        ]);
        const points = fillBuckets(series, { from: w.from, to: w.to, interval }, () => ({ enrollments: 0, cancelled: 0, with_access: 0 })).map((p) => ({
            period: p.period,
            enrollments: p.enrollments,
            cancelled: p.cancelled,
            withAccess: p.with_access,
        }));
        let running = 0;
        for (const p of points) p.cumulative = running += p.enrollments;
        return {
            period: { from: w.from.toISOString(), to: w.to.toISOString(), interval },
            totals: { current: totals.current, previousPeriod: totals.previous, changePercent: change(totals.current, totals.previous) },
            series: points,
            topCourses: byCourse.map((r) => ({ courseId: Number(r.course_id), title: r.title, enrollments: r.enrollments })),
        };
    });
}

// ---------------------------------------------------------------- student engagement

async function studentEngagement({ days = 30, inactiveDays = 14, fresh = false } = {}, now = new Date()) {
    return cached(`engagement:${days}:${inactiveDays}`, fresh, async () => {
        const w = window({ days }, now);
        const today = startOfDayUtc(now);
        const since7 = new Date(now.getTime() - 7 * DAY_MS);
        const quietSince = new Date(now.getTime() - inactiveDays * DAY_MS);
        const lookback = new Date(Math.min(w.from.getTime(), quietSince.getTime()));
        const [daily, [headline], byKind, completions, atRisk] = await Promise.all([
            prisma.$queryRaw`/* j20:engagement_daily */
                ${activitySql(w.from, w.to)}
                SELECT date_trunc('day', at) AS bucket, COUNT(DISTINCT who)::int AS active, COUNT(*)::int AS events
                  FROM learner_ev GROUP BY 1 ORDER BY 1`,
            prisma.$queryRaw`/* j20:engagement_headline */
                ${activitySql(w.from, w.to)}
                SELECT COUNT(DISTINCT who) FILTER (WHERE at >= ${today})::int AS dau,
                       COUNT(DISTINCT who) FILTER (WHERE at >= ${since7})::int AS wau,
                       COUNT(DISTINCT who)::int AS mau
                  FROM learner_ev`,
            prisma.$queryRaw`/* j20:engagement_by_kind */
                ${activitySql(w.from, w.to)}
                SELECT kind, COUNT(*)::int AS events, COUNT(DISTINCT who)::int AS learners FROM learner_ev GROUP BY kind`,
            prisma.$queryRaw`/* j20:engagement_completions */
                SELECT date_trunc('day', lp."completedAt") AS bucket, COUNT(*)::int AS lessons
                  FROM "LessonProgress" lp
                 WHERE lp.completed AND lp."completedAt" >= ${w.from} AND lp."completedAt" < ${w.to}
                 GROUP BY 1 ORDER BY 1`,
            prisma.$queryRaw`/* j20:engagement_at_risk */
                ${activitySql(lookback, now)},
                last_seen AS (SELECT who, MAX(at) AS last_at FROM learner_ev GROUP BY who),
                enrolled AS (
                    SELECT lower(e."studentEmail") AS who, MAX(e."studentName") AS name, COUNT(*)::int AS courses, MIN(e."enrolledAt") AS since
                      FROM "Enrollment" e
                     WHERE e."enrollmentStatus" IN ('ENROLLED', 'ACTIVE') AND e."enrolledAt" < ${quietSince}
                     GROUP BY lower(e."studentEmail"))
                SELECT en.who AS email, en.name, en.courses, en.since, ls.last_at
                  FROM enrolled en LEFT JOIN last_seen ls ON ls.who = en.who
                 WHERE en.who NOT IN (SELECT who FROM staff)
                   AND (ls.last_at IS NULL OR ls.last_at < ${quietSince})
                 ORDER BY ls.last_at ASC NULLS FIRST, en.since ASC
                 LIMIT 200`,
        ]);
        const series = fillBuckets(daily, { from: w.from, to: w.to, interval: "day" }, () => ({ active: 0, events: 0 }));
        const done = new Map(completions.map((r) => [dayKey(r.bucket), r.lessons]));
        for (const p of series) p.lessonsCompleted = done.get(p.period) || 0;
        const avgDaily = series.length ? series.reduce((s, p) => s + p.active, 0) / series.length : 0;
        const kinds = Object.fromEntries(["login", "lesson", "assessment", "copilot"].map((k) => [k, { events: 0, learners: 0 }]));
        for (const r of byKind) kinds[r.kind] = { events: r.events, learners: r.learners };
        return {
            period: { from: w.from.toISOString(), to: w.to.toISOString(), days: w.days },
            activeLearners: { today: headline.dau, last7Days: headline.wau, inPeriod: headline.mau, averageDaily: round(avgDaily, 1) },
            stickiness: pct(avgDaily, headline.mau), // average daily / period active, %
            byActivity: kinds,
            lessonsCompleted: series.reduce((s, p) => s + p.lessonsCompleted, 0),
            series,
            atRisk: {
                inactiveDays,
                count: atRisk.length,
                learners: atRisk.slice(0, 50).map((r) => ({ email: r.email, name: r.name, courses: r.courses, enrolledSince: r.since, lastActiveAt: r.last_at })),
            },
        };
    });
}

// ---------------------------------------------------------------- copilot usage

async function copilotUsage({ days = 30, fresh = false } = {}, now = new Date()) {
    return cached(`copilot:${days}`, fresh, async () => {
        const w = window({ days }, now);
        const [[totals], byKind, daily, lessons, legacy] = await Promise.all([
            prisma.$queryRaw`/* j20:copilot_totals */
                SELECT COUNT(*)::int AS requests, COUNT(DISTINCT "userId")::int AS users,
                       COALESCE(SUM("tokenCount"), 0)::bigint AS tokens,
                       AVG("latencyMs")::float AS avg_latency,
                       percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs")::float AS p95_latency,
                       COUNT("feedbackRating")::int AS feedback,
                       COUNT(*) FILTER (WHERE "feedbackRating" > 0)::int AS helpful
                  FROM "CopilotInteraction" WHERE "createdAt" >= ${w.from} AND "createdAt" < ${w.to}`,
            prisma.$queryRaw`/* j20:copilot_by_kind */
                SELECT kind, COUNT(*)::int AS requests, COUNT(DISTINCT "userId")::int AS users,
                       COALESCE(SUM("tokenCount"), 0)::bigint AS tokens, AVG("latencyMs")::float AS avg_latency,
                       COUNT("feedbackRating")::int AS feedback, COUNT(*) FILTER (WHERE "feedbackRating" > 0)::int AS helpful
                  FROM "CopilotInteraction" WHERE "createdAt" >= ${w.from} AND "createdAt" < ${w.to}
                 GROUP BY kind ORDER BY requests DESC, kind`,
            prisma.$queryRaw`/* j20:copilot_daily */
                SELECT date_trunc('day', "createdAt") AS bucket, COUNT(*)::int AS requests, COUNT(DISTINCT "userId")::int AS users
                  FROM "CopilotInteraction" WHERE "createdAt" >= ${w.from} AND "createdAt" < ${w.to}
                 GROUP BY 1 ORDER BY 1`,
            prisma.$queryRaw`/* j20:copilot_lessons */
                SELECT ci."lessonId" AS lesson_id, l.title, COUNT(*)::int AS requests, COUNT(DISTINCT ci."userId")::int AS users
                  FROM "CopilotInteraction" ci LEFT JOIN "Lesson" l ON l.id = ci."lessonId"
                 WHERE ci."createdAt" >= ${w.from} AND ci."createdAt" < ${w.to} AND ci."lessonId" IS NOT NULL
                 GROUP BY ci."lessonId", l.title ORDER BY requests DESC, ci."lessonId" LIMIT 10`,
            days === 30 ? legacyCopilotUsage(now).catch(() => null) : Promise.resolve(null),
        ]);
        return {
            period: { from: w.from.toISOString(), to: w.to.toISOString(), days: w.days },
            totals: {
                requests: totals.requests,
                uniqueUsers: totals.users,
                tokens: num(totals.tokens),
                averageLatencyMs: round(totals.avg_latency, 0),
                p95LatencyMs: round(totals.p95_latency, 0),
                feedbackCount: totals.feedback,
                helpfulRate: pct(totals.helpful, totals.feedback),
            },
            byKind: byKind.map((r) => ({ kind: r.kind, requests: r.requests, uniqueUsers: r.users, tokens: num(r.tokens), averageLatencyMs: round(r.avg_latency, 0), feedbackCount: r.feedback, helpfulRate: pct(r.helpful, r.feedback) })),
            series: fillBuckets(daily, { from: w.from, to: w.to, interval: "day" }, () => ({ requests: 0, users: 0 })),
            topLessons: lessons.map((r) => ({ lessonId: r.lesson_id, title: r.title, requests: r.requests, uniqueUsers: r.users })),
            // Shape of the older /analytics/copilot-usage response, kept for existing callers.
            ...(legacy ? { endpoints: legacy.endpoints } : {}),
        };
    });
}

module.exports = { dashboard, coursePerformance, enrollmentTrends, studentEngagement, copilotUsage, clearCache, fillBuckets, _window: window };
