// J16: admin audit log APIs (mounted at /api/admin/audit-logs).
const express = require("express");
const { authenticateToken } = require("../middleware/lmsLegacyAccess");
const requirePermission = require("../middleware/requirePermission");
const audit = require("../services/adminAuditService");

const router = express.Router();

function handle(fn) {
    return async (req, res, next) => {
        try {
            await fn(req, res, next);
        } catch (error) {
            if (error instanceof audit.AuditError) {
                const { status, code, message, field } = error;
                return res.status(status).json({ success: false, code, message, ...(field ? { field } : {}) });
            }
            return next(error);
        }
    };
}

const canView = [authenticateToken, requirePermission("view_audit_log")];
const canExport = [authenticateToken, requirePermission("export_audit_log")];

/**
 * @swagger
 * tags:
 *   name: Audit Logs
 *   description: >
 *     J16 - every change an Admin makes is recorded automatically (who, when,
 *     what, from which IP, and the result), together with the detailed events
 *     written by user management, RBAC, attendance and MFA. Secrets are redacted.
 * components:
 *   parameters:
 *     AuditFrom: { in: query, name: from, schema: { type: string, format: date, example: "2026-12-01" }, description: "From this date or time (inclusive)" }
 *     AuditTo: { in: query, name: to, schema: { type: string, format: date, example: "2026-12-31" }, description: "Up to this date (a date includes the whole day)" }
 *     AuditActor: { in: query, name: actor, schema: { type: string, example: "admin@thinkzai.com" }, description: Actor email or name (part of it) }
 *     AuditActorId: { in: query, name: actorId, schema: { type: integer } }
 *     AuditAction: { in: query, name: action, schema: { type: string, example: "courses.update,rbac.*" }, description: "One or more actions, comma separated; end with .* for a prefix" }
 *     AuditOutcome: { in: query, name: outcome, schema: { type: string, enum: [success, failed] } }
 */

/**
 * @swagger
 * /api/admin/audit-logs:
 *   get:
 *     tags: [Audit Logs]
 *     summary: List audit log entries, newest first (filter by date, actor, action)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - $ref: '#/components/parameters/AuditFrom'
 *       - $ref: '#/components/parameters/AuditTo'
 *       - $ref: '#/components/parameters/AuditActor'
 *       - $ref: '#/components/parameters/AuditActorId'
 *       - $ref: '#/components/parameters/AuditAction'
 *       - $ref: '#/components/parameters/AuditOutcome'
 *       - { in: query, name: actorRole, schema: { type: string, example: Admin } }
 *       - { in: query, name: targetUserId, schema: { type: integer } }
 *       - { in: query, name: method, schema: { type: string, enum: [POST, PUT, PATCH, DELETE] } }
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *     responses:
 *       200:
 *         description: One page of entries
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 - id: 418
 *                   createdAt: "2026-12-29T09:41:12.000Z"
 *                   action: courses.update
 *                   kind: request
 *                   actor: { id: 1, name: System Administrator, email: admin@thinkzai.com, role: Admin }
 *                   targetUser: null
 *                   target: courses/10
 *                   method: PUT
 *                   path: /api/courses/10
 *                   statusCode: 200
 *                   outcome: success
 *                   ip: "203.0.113.7"
 *                   details: { body: { title: "Python Programming for Beginners" } }
 *               pagination: { page: 1, limit: 25, total: 1, totalPages: 1 }
 *       400: { description: Bad filter (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Missing view_audit_log permission (PERMISSION_DENIED) }
 */
router.get("/", ...canView, handle(async (req, res) => {
    const { items, pagination } = await audit.list(req.query);
    res.json({ success: true, data: items, pagination });
}));

/**
 * @swagger
 * /api/admin/audit-logs/search:
 *   get:
 *     tags: [Audit Logs]
 *     summary: Search audit log entries by text (action, actor, path, target and details)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: q, required: true, schema: { type: string, minLength: 2, maxLength: 100, example: "Python" } }
 *       - $ref: '#/components/parameters/AuditFrom'
 *       - $ref: '#/components/parameters/AuditTo'
 *       - $ref: '#/components/parameters/AuditActor'
 *       - $ref: '#/components/parameters/AuditAction'
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *     responses:
 *       200:
 *         description: Matching entries, newest first
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               query: Python
 *               data:
 *                 - { id: 418, createdAt: "2026-12-29T09:41:12.000Z", action: courses.update, kind: request, actor: { id: 1, name: System Administrator, email: admin@thinkzai.com, role: Admin }, target: courses/10, method: PUT, path: /api/courses/10, statusCode: 200, outcome: success }
 *               pagination: { page: 1, limit: 25, total: 1, totalPages: 1 }
 *       400: { description: Search text missing or too short (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Missing view_audit_log permission (PERMISSION_DENIED) }
 */
router.get("/search", ...canView, handle(async (req, res) => {
    const query = { ...req.query, q: req.query.q ?? "" };
    const { items, pagination } = await audit.list(query);
    res.json({ success: true, query: query.q, data: items, pagination });
}));

/**
 * @swagger
 * /api/admin/audit-logs/actions:
 *   get:
 *     tags: [Audit Logs]
 *     summary: The actions recorded so far, with counts (for filters)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Actions, A to Z
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data: [{ action: attendance.correct, count: 3 }, { action: courses.update, count: 12 }]
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Missing view_audit_log permission (PERMISSION_DENIED) }
 */
router.get("/actions", ...canView, handle(async (_req, res) => {
    res.json({ success: true, data: await audit.actions() });
}));

/**
 * @swagger
 * /api/admin/audit-logs/export:
 *   get:
 *     tags: [Audit Logs]
 *     summary: Download matching entries as CSV or JSON (up to 10,000 rows)
 *     description: Takes the same filters as the list, plus q. The export itself is recorded as audit.export.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: format, schema: { type: string, enum: [csv, json], default: csv } }
 *       - { in: query, name: q, schema: { type: string } }
 *       - $ref: '#/components/parameters/AuditFrom'
 *       - $ref: '#/components/parameters/AuditTo'
 *       - $ref: '#/components/parameters/AuditActor'
 *       - $ref: '#/components/parameters/AuditAction'
 *     responses:
 *       200:
 *         description: File download. X-Audit-Truncated is "true" when more than 10,000 rows matched.
 *         content:
 *           text/csv:
 *             example: "ID,Time (UTC),Actor,Actor email,Actor role,Action,Method,Path,Target,Target user,Result,Status code,IP,Details\r\n418,2026-12-29T09:41:12.000Z,System Administrator,admin@thinkzai.com,Admin,courses.update,PUT,/api/courses/10,courses/10,,success,200,203.0.113.7,\"{\"\"body\"\":{}}\"\r\n"
 *           application/json:
 *             example: { exportedAt: "2026-12-29T10:00:00.000Z", total: 1, returned: 1, truncated: false, filters: {}, items: [{ id: 418, action: courses.update }] }
 *       400: { description: Bad format or filter (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Missing export_audit_log permission (PERMISSION_DENIED) }
 */
router.get("/export", ...canExport, handle(async (req, res) => {
    const file = await audit.exportLogs(req.lmsUser, req.query);
    res.set({
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Audit-Truncated": String(file.truncated),
        "Access-Control-Expose-Headers": "Content-Disposition, X-Audit-Truncated",
    });
    res.send(file.body);
}));

module.exports = router;
