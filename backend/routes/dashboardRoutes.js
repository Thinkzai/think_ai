// J4: admin dashboard metrics, mounted at /api/dashboard. Admin only.
const express = require("express");
const { z } = require("zod");

const requireRole = require("../middleware/requireRole");
const dashboardService = require("../services/dashboardService");
const { successResponse } = require("../utils/response");

const router = express.Router();

router.use(requireRole(["Admin"]));

/** Parses an optional integer query value within [min, max]. */
function intQuery(name, { min, max, fallback }) {
    return z.object({
        [name]: z.coerce.number().int().min(min).max(max).optional().default(fallback),
    }).passthrough();
}

/** Sends a 400 with the standard error shape for a bad query value. */
function badQuery(res, error) {
    const issue = error.issues[0];
    return res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: `${issue.path.join(".")}: ${issue.message}`,
        field: issue.path.join("."),
    });
}

/** Wraps a handler so any failure becomes a standard 500 response. */
function handle(label, fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            console.error(`[dashboard] ${label} failed:`, error.message);
            res.status(500).json({ success: false, code: "DASHBOARD_ERROR", message: `Could not load ${label}.` });
        }
    };
}

/**
 * @swagger
 * tags:
 *   name: Dashboard
 *   description: Admin dashboard metrics (J4). Admin role required.
 */

/**
 * @swagger
 * /api/dashboard/revenue-mtd:
 *   get:
 *     summary: Revenue for the current month so far
 *     description: Sum of captured payments since the 1st of this month, in rupees, compared with the same days of last month.
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Revenue summary
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Revenue (MTD)
 *               data: { amount: 998, currency: INR, payments: 2, previousPeriodAmount: 499, changePercent: 100, from: "2026-12-01T00:00:00.000Z", to: "2026-12-21T10:00:00.000Z" }
 *       401: { description: Missing or invalid token }
 *       403: { description: Not an admin }
 */
router.get("/revenue-mtd", handle("revenue", async (req, res) => {
    successResponse(res, 200, "Revenue (MTD)", await dashboardService.getRevenueMtd());
}));

/**
 * @swagger
 * /api/dashboard/active-learners:
 *   get:
 *     summary: Learners active in the last N days
 *     description: Learners who watched a lesson or submitted an assessment in the window.
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: days
 *         schema: { type: integer, minimum: 1, maximum: 365, default: 30 }
 *     responses:
 *       200:
 *         description: Active learner count
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Active learners
 *               data: { count: 12, totalLearners: 40, windowDays: 30, since: "2026-11-21T10:00:00.000Z" }
 *       400: { description: Invalid days value }
 *       401: { description: Missing or invalid token }
 *       403: { description: Not an admin }
 */
router.get("/active-learners", handle("active learners", async (req, res) => {
    const parsed = intQuery("days", { min: 1, max: 365, fallback: 30 }).safeParse(req.query);
    if (!parsed.success) return badQuery(res, parsed.error);
    successResponse(res, 200, "Active learners", await dashboardService.getActiveLearners({ days: parsed.data.days }));
}));

/**
 * @swagger
 * /api/dashboard/pending-approvals:
 *   get:
 *     summary: Items waiting for staff action
 *     description: Enrollments whose course access is not unlocked yet, plus assessment submissions waiting to be graded.
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Pending counts
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Pending approvals
 *               data: { count: 5, enrollments: 2, submissions: 3 }
 *       401: { description: Missing or invalid token }
 *       403: { description: Not an admin }
 */
router.get("/pending-approvals", handle("pending approvals", async (req, res) => {
    successResponse(res, 200, "Pending approvals", await dashboardService.getPendingApprovals());
}));

/**
 * @swagger
 * /api/dashboard/enrollment-trend:
 *   get:
 *     summary: New enrollments per day
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: days
 *         schema: { type: integer, minimum: 7, maximum: 365, default: 30 }
 *     responses:
 *       200:
 *         description: Daily enrollment counts, oldest first, zero-filled
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Enrollment trend
 *               data: { days: 7, total: 3, points: [{ date: "2026-12-15", count: 0 }, { date: "2026-12-16", count: 2 }] }
 *       400: { description: Invalid days value }
 *       401: { description: Missing or invalid token }
 *       403: { description: Not an admin }
 */
router.get("/enrollment-trend", handle("enrollment trend", async (req, res) => {
    const parsed = intQuery("days", { min: 7, max: 365, fallback: 30 }).safeParse(req.query);
    if (!parsed.success) return badQuery(res, parsed.error);
    successResponse(res, 200, "Enrollment trend", await dashboardService.getEnrollmentTrend({ days: parsed.data.days }));
}));

/**
 * @swagger
 * /api/dashboard/recent-activity:
 *   get:
 *     summary: Latest enrollments, payments and submissions
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 10 }
 *     responses:
 *       200:
 *         description: Activity items, newest first
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Recent activity
 *               data: [{ id: payment-3, type: PAYMENT, message: "Payment of ₹499.00 for Razorpay Test Course", at: "2026-12-17T10:19:18.000Z" }]
 *       400: { description: Invalid limit value }
 *       401: { description: Missing or invalid token }
 *       403: { description: Not an admin }
 */
router.get("/recent-activity", handle("recent activity", async (req, res) => {
    const parsed = intQuery("limit", { min: 1, max: 50, fallback: 10 }).safeParse(req.query);
    if (!parsed.success) return badQuery(res, parsed.error);
    successResponse(res, 200, "Recent activity", await dashboardService.getRecentActivity({ limit: parsed.data.limit }));
}));

module.exports = router;
