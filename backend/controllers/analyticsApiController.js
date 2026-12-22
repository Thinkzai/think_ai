// J20: request validation + responses for the analytics APIs.
const { z } = require("zod");
const svc = require("../services/analyticsApiService");

const DAY_MS = 86400000;
const bool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const days = (max = 365) => z.coerce.number().int("days must be a whole number").min(1, "days must be at least 1").max(max, `days must be ${max} or less`);
// A plain date in `to` means "through the end of that day" (the bound is exclusive).
const date = (name, wholeDay = false) =>
    z
        .string()
        .trim()
        .refine((v) => /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) && !Number.isNaN(Date.parse(v)), `${name} must be a date like 2026-12-01`)
        .transform((v) => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(v);
            const day = new Date(`${v}T00:00:00.000Z`);
            return wholeDay ? new Date(day.getTime() + DAY_MS) : day;
        });
const range = (schema, maxDays) =>
    schema
        .refine((v) => !v.from || !v.to || v.from < v.to, { message: "from must be before to", path: ["from"] })
        .refine((v) => !v.from || !v.to || (v.to - v.from) / DAY_MS <= maxDays, { message: `The range can be at most ${maxDays} days`, path: ["to"] });

const dashboardQuery = z.object({ days: days().optional().default(30), fresh: bool.optional().default(false) });
const courseQuery = range(
    z.object({
        from: date("from").optional(),
        to: date("to", true).optional(),
        courseId: z.coerce.number().int().positive("courseId must be a positive number").optional(),
        status: z.enum(["ACTIVE", "INACTIVE"], { errorMap: () => ({ message: "status must be ACTIVE (published) or INACTIVE" }) }).optional(),
        sort: z.enum(["enrollments", "completion", "score", "revenue", "title"]).optional().default("enrollments"),
        limit: z.coerce.number().int().min(1).max(200, "limit must be 200 or less").optional().default(50),
        fresh: bool.optional().default(false),
    }),
    3660
);
const MAX_BUCKETS = { day: 366, week: 260, month: 120 };
const trendQuery = z
    .object({
        from: date("from").optional(),
        to: date("to", true).optional(),
        days: days(3650).optional().default(30),
        interval: z.enum(["day", "week", "month"], { errorMap: () => ({ message: "interval must be day, week or month" }) }).optional().default("day"),
        courseId: z.coerce.number().int().positive("courseId must be a positive number").optional(),
        fresh: bool.optional().default(false),
    })
    .refine((v) => !v.from || !v.to || v.from < v.to, { message: "from must be before to", path: ["from"] })
    .refine(
        (v) => {
            const span = v.from ? ((v.to || new Date()) - v.from) / DAY_MS : v.days;
            const per = { day: 1, week: 7, month: 30 }[v.interval];
            return span / per <= MAX_BUCKETS[v.interval];
        },
        { message: "Too many points for this interval. Use a shorter range or a larger interval (week or month).", path: ["interval"] }
    );
const engagementQuery = z
    .object({ days: days().optional().default(30), inactiveDays: days(180).optional().default(14), fresh: bool.optional().default(false) });
const copilotQuery = z.object({ days: days().optional().default(30), fresh: bool.optional().default(false) });

function handle(label, schema, fn) {
    return async (req, res) => {
        const parsed = schema.safeParse(req.query || {});
        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            const field = issue.path.join(".") || undefined;
            return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(field ? { field } : {}) });
        }
        try {
            const { cached, ...data } = await fn(parsed.data);
            res.set("Cache-Control", "private, max-age=30");
            return res.status(200).json({ success: true, data, meta: { cached, generatedAt: new Date().toISOString() } });
        } catch (error) {
            console.error(`[analytics] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Could not build this report. Please try again." });
        }
    };
}

module.exports = {
    dashboard: handle("dashboard", dashboardQuery, (q) => svc.dashboard(q)),
    coursePerformance: handle("course performance", courseQuery, (q) => svc.coursePerformance(q)),
    enrollmentTrends: handle("enrollment trends", trendQuery, (q) => svc.enrollmentTrends(q)),
    studentEngagement: handle("student engagement", engagementQuery, (q) => svc.studentEngagement(q)),
    copilotUsage: handle("copilot usage", copilotQuery, (q) => svc.copilotUsage(q)),
};
