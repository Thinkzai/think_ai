// J20: analytics APIs. Mounted at /api/v1/analytics and at /api/analytics
// BEFORE the older analytics router (which keeps /enrollments, /course-enrollments,
// /course-completion, /assessment and /heatmap for the current admin page).
// Roles are read from the database.
const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const c = require("../controllers/analyticsApiController");

const router = express.Router();
const adminOnly = [authenticateToken, authorizeRoles("Admin")];
const staff = [authenticateToken, authorizeRoles("Admin", "Instructor")];

/**
 * @swagger
 * /api/v1/analytics/dashboard:
 *   get:
 *     summary: Platform KPIs for the admin dashboard - Admin (J20)
 *     description: Users, active learners, courses, enrollments (with change vs the previous period), completion rate, assessment scores, revenue and Copilot use. Cached for 60 seconds; fresh=true bypasses the cache.
 *     tags: [Analytics]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: days, schema: { type: integer, default: 30, maximum: 365 } }
 *       - { in: query, name: fresh, schema: { type: boolean, default: false } }
 *     responses:
 *       200: { description: KPIs }
 *       401: { description: Not signed in }
 *       403: { description: Not an admin }
 */
router.get("/dashboard", ...adminOnly, c.dashboard);

/**
 * @swagger
 * /api/v1/analytics/course-performance:
 *   get:
 *     summary: Per-course enrollments, completion, progress, scores and revenue - Admin, Instructor (J20)
 *     description: All time unless from/to are given (filters by enrollment date).
 *     tags: [Analytics]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: courseId, schema: { type: integer } }
 *       - { in: query, name: status, schema: { type: string, enum: [ACTIVE, INACTIVE] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [enrollments, completion, score, revenue, title], default: enrollments } }
 *       - { in: query, name: limit, schema: { type: integer, default: 50, maximum: 200 } }
 *     responses:
 *       200: { description: Courses with totals }
 *       400: { description: Invalid range }
 */
router.get("/course-performance", ...staff, c.coursePerformance);

/**
 * @swagger
 * /api/v1/analytics/enrollment-trends:
 *   get:
 *     summary: Enrollments over time with no gaps - Admin, Instructor (J20)
 *     description: Points per day, week (Monday start) or month, a running total, the change vs the previous period of the same length, and the top 10 courses.
 *     tags: [Analytics]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: days, schema: { type: integer, default: 30 } }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: interval, schema: { type: string, enum: [day, week, month], default: day } }
 *       - { in: query, name: courseId, schema: { type: integer } }
 *     responses:
 *       200: { description: "Series, totals and top courses" }
 *       400: { description: Invalid range or too many points }
 */
router.get("/enrollment-trends", ...staff, c.enrollmentTrends);

/**
 * @swagger
 * /api/v1/analytics/student-engagement:
 *   get:
 *     summary: Active learners, activity mix, lessons completed and at-risk learners - Admin, Instructor (J20)
 *     description: Activity = sign-in, lesson progress, assessment submission or Copilot question by a learner (staff excluded). At-risk = enrolled learners with no activity for inactiveDays.
 *     tags: [Analytics]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: days, schema: { type: integer, default: 30, maximum: 365 } }
 *       - { in: query, name: inactiveDays, schema: { type: integer, default: 14, maximum: 180 } }
 *     responses:
 *       200: { description: Engagement report }
 */
router.get("/student-engagement", ...staff, c.studentEngagement);

/**
 * @swagger
 * /api/v1/analytics/copilot-usage:
 *   get:
 *     summary: Copilot requests, users, tokens, latency (avg and p95), helpful rate, top lessons - Admin (J20)
 *     description: Also returns the older `endpoints` list (for days=30) so existing callers keep working.
 *     tags: [Analytics]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: days, schema: { type: integer, default: 30, maximum: 365 } }
 *     responses:
 *       200: { description: Copilot usage }
 *       403: { description: Not an admin }
 */
router.get("/copilot-usage", ...adminOnly, c.copilotUsage);

module.exports = router;
