// J4: numbers for the admin dashboard (revenue, active learners, pending
// approvals, enrollment trend, recent activity). Read-only queries.
const prisma = require("../config/database");

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of the current calendar month (server time). */
function startOfMonth(now = new Date()) {
    return new Date(now.getFullYear(), now.getMonth(), 1);
}

/** Start of the given day (server time). */
function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** YYYY-MM-DD in server time, used as the trend bucket key. */
function dayKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/** Percent change from previous to current, or null when there is no base. */
function percentChange(current, previous) {
    if (!previous) return null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
}

/**
 * Revenue for the month so far, compared with the same days of last month.
 * Amounts are stored in paise and returned in rupees.
 */
async function getRevenueMtd(now = new Date()) {
    const monthStart = startOfMonth(now);
    const prevMonthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() - 1, 1);
    const prevSamePoint = new Date(prevMonthStart.getTime() + (now.getTime() - monthStart.getTime()));
    const prevEnd = prevSamePoint < monthStart ? prevSamePoint : monthStart;

    const [current, previous] = await Promise.all([
        prisma.payment.aggregate({
            where: { status: "CAPTURED", createdAt: { gte: monthStart, lte: now } },
            _sum: { amount: true },
            _count: { _all: true },
        }),
        prisma.payment.aggregate({
            where: { status: "CAPTURED", createdAt: { gte: prevMonthStart, lt: prevEnd } },
            _sum: { amount: true },
        }),
    ]);

    const amount = (current._sum.amount || 0) / 100;
    const previousAmount = (previous._sum.amount || 0) / 100;
    return {
        amount,
        currency: "INR",
        payments: current._count._all || 0,
        previousPeriodAmount: previousAmount,
        changePercent: percentChange(amount, previousAmount),
        from: monthStart.toISOString(),
        to: now.toISOString(),
    };
}

/**
 * Learners who watched a lesson or submitted an assessment in the last
 * `days` days, out of all active learner accounts.
 */
async function getActiveLearners({ days = 30, now = new Date() } = {}) {
    const since = new Date(now.getTime() - days * DAY_MS);
    const [active, totalLearners] = await Promise.all([
        prisma.enrollment.findMany({
            where: {
                OR: [
                    { lessonProgress: { some: { updatedAt: { gte: since } } } },
                    { assessmentSubmissions: { some: { submittedAt: { gte: since } } } },
                ],
            },
            select: { studentEmail: true },
            distinct: ["studentEmail"],
        }),
        prisma.user.count({ where: { role: { equals: "Learner", mode: "insensitive" }, status: "ACTIVE" } }),
    ]);
    const unique = new Set(active.map((row) => String(row.studentEmail).trim().toLowerCase()));
    return { count: unique.size, totalLearners, windowDays: days, since: since.toISOString() };
}

/**
 * Items waiting for staff: enrollments whose course access is not unlocked
 * yet, and assessment submissions waiting to be graded.
 */
async function getPendingApprovals() {
    const [enrollments, submissions] = await Promise.all([
        prisma.enrollment.count({ where: { enrollmentStatus: "ENROLLED", courseAccess: false } }),
        prisma.assessmentSubmission.count({ where: { status: "SUBMITTED" } }),
    ]);
    return { count: enrollments + submissions, enrollments, submissions };
}

/** New enrollments per day for the last `days` days, zero-filled. */
async function getEnrollmentTrend({ days = 30, now = new Date() } = {}) {
    const today = startOfDay(now);
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1));
    const rows = await prisma.enrollment.findMany({
        where: { enrolledAt: { gte: from } },
        select: { enrolledAt: true },
    });

    const buckets = new Map();
    for (let i = 0; i < days; i++) {
        buckets.set(dayKey(new Date(from.getFullYear(), from.getMonth(), from.getDate() + i)), 0);
    }
    for (const row of rows) {
        const key = dayKey(new Date(row.enrolledAt));
        if (buckets.has(key)) buckets.set(key, buckets.get(key) + 1);
    }
    const points = [...buckets.entries()].map(([date, count]) => ({ date, count }));
    return { days, total: rows.length, points };
}

/** Latest enrollments, payments and submissions, newest first. */
async function getRecentActivity({ limit = 10 } = {}) {
    const [enrollments, payments, submissions] = await Promise.all([
        prisma.enrollment.findMany({
            orderBy: { enrolledAt: "desc" },
            take: limit,
            select: {
                id: true, studentName: true, enrolledAt: true,
                batch: { select: { course: { select: { title: true } } } },
            },
        }),
        prisma.payment.findMany({
            where: { status: "CAPTURED" },
            orderBy: { createdAt: "desc" },
            take: limit,
            select: { id: true, email: true, courseTitle: true, amount: true, currency: true, createdAt: true },
        }),
        prisma.assessmentSubmission.findMany({
            where: { status: { in: ["SUBMITTED", "GRADED"] } },
            orderBy: { submittedAt: "desc" },
            take: limit,
            select: {
                id: true, status: true, submittedAt: true,
                assessment: { select: { title: true } },
                enrollment: { select: { studentName: true } },
            },
        }),
    ]);

    const items = [
        ...enrollments.map((e) => ({
            id: `enrollment-${e.id}`,
            type: "ENROLLMENT",
            message: `${e.studentName} enrolled in ${e.batch?.course?.title || "a course"}`,
            at: e.enrolledAt,
        })),
        ...payments.map((p) => ({
            id: `payment-${p.id}`,
            type: "PAYMENT",
            message: `Payment of ${p.currency === "INR" ? "₹" : `${p.currency} `}${(p.amount / 100).toFixed(2)}${p.courseTitle ? ` for ${p.courseTitle}` : ""}`,
            at: p.createdAt,
        })),
        ...submissions.map((s) => ({
            id: `submission-${s.id}`,
            type: s.status === "GRADED" ? "SUBMISSION_GRADED" : "SUBMISSION",
            message: `${s.enrollment?.studentName || "A learner"} submitted ${s.assessment?.title || "an assessment"}`,
            at: s.submittedAt,
        })),
    ];

    items.sort((a, b) => new Date(b.at) - new Date(a.at));
    return items.slice(0, limit).map((item) => ({ ...item, at: new Date(item.at).toISOString() }));
}

module.exports = {
    getRevenueMtd,
    getActiveLearners,
    getPendingApprovals,
    getEnrollmentTrend,
    getRecentActivity,
    _internal: { startOfMonth, dayKey, percentChange },
};
