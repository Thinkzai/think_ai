/*
 * Admin RBAC API (J-04, completed in J15): the roles x permissions matrix.
 *
 *   GET   /api/admin/rbac/matrix        full matrix with effective permissions
 *   PATCH /api/admin/rbac/permissions   grant/revoke (or override) one permission
 *   GET   /api/admin/rbac/inheritance   who inherits what, per role
 *   POST  /api/admin/rbac/override      set or clear a per-role override
 *   GET   /api/admin/rbac/history       recent matrix changes (audit log)
 *
 * Auth: strict JWT (role read from the database) + the "assign_roles"
 * permission (Admin). Changes are stored in the database and written to the
 * audit log (permissionService.applyChange).
 */
const express = require("express");
const { z } = require("zod");

const { authenticateToken } = require("../middleware/lmsLegacyAccess");
const requirePermission = require("../middleware/requirePermission");
const permissionService = require("../services/permissionService");
const { ROLE_HIERARCHY } = require("../config/roleHierarchy");

const router = express.Router();
router.use(authenticateToken, requirePermission("assign_roles"));

const reason = z.string().trim().max(300, "reason must be 300 characters or fewer").optional();

const patchSchema = z
    .object({
        role: z.string({ required_error: "role is required" }).trim().min(1, "role is required"),
        permission: z.string({ required_error: "permission is required" }).trim().min(1, "permission is required"),
        granted: z.boolean().optional(),
        effect: z.enum(["allow", "deny"]).nullable().optional(),
        reason,
    })
    .refine((body) => body.granted !== undefined || body.effect !== undefined, {
        message: 'Send "granted" (true/false) for a direct grant or "effect" ("allow" | "deny" | null) for an override',
    });

const overrideSchema = z.object({
    role: z.string({ required_error: "role is required" }).trim().min(1, "role is required"),
    permission: z.string({ required_error: "permission is required" }).trim().min(1, "permission is required"),
    effect: z.enum(["allow", "deny"], { errorMap: () => ({ message: 'effect must be "allow", "deny" or null' }) }).nullable(),
    reason,
});

const historyQuery = z.object({ limit: z.coerce.number().int().min(1).max(200, "limit must be 200 or less").optional().default(50) });

function handle(fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof z.ZodError) {
                const issue = error.issues[0];
                return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(issue.path.length ? { field: issue.path.join(".") } : {}) });
            }
            if (error instanceof permissionService.RbacError) {
                return res.status(error.status).json({ success: false, code: error.code, message: error.message });
            }
            console.error("[rbac] request failed:", error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const actorOf = (req) => ({ id: req.lmsUser?.id, role: req.lmsUser?.role });

function matrixBody() {
    const base = permissionService.getMatrix();
    const roles = Object.keys(base.grants || {});
    const matrix = Object.fromEntries(
        roles.map((role) => [role, Object.fromEntries(permissionService.PERMISSIONS.map((p) => [p, permissionService.resolve(role, p)]))])
    );
    return { success: true, hierarchy: ROLE_HIERARCHY, roles, ...base, matrix, meta: permissionService.meta() };
}

/**
 * @swagger
 * /api/admin/rbac/matrix:
 *   get:
 *     summary: Roles x permissions matrix with inherited and overridden values - Admin (J15)
 *     tags: [RBAC]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Requires the `assign_roles` permission (Admin). For every role and permission,
 *       `matrix` says whether it is allowed and why: `direct`, `inherited` (with `from`),
 *       `override`, or `none`. `meta.lastChangedAt` is the time of the last admin change.
 *     responses:
 *       200: { description: "hierarchy, roles, permissions, grants, overrides, effective, matrix, meta" }
 *       401: { description: Missing or invalid token }
 *       403: { description: Lacks assign_roles }
 */
router.get("/matrix", handle(async (req, res) => {
    await permissionService.ensureFresh();
    res.json(matrixBody());
}));

/**
 * @swagger
 * /api/admin/rbac/permissions:
 *   patch:
 *     summary: Grant or revoke a permission for a role - Admin (J15)
 *     tags: [RBAC]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       `granted` sets a direct grant (inherited by every senior role).
 *       `effect` sets a per-role override that beats inheritance: "allow",
 *       "deny", or null to clear it. The change is saved, applies on every server
 *       within a few seconds, and is written to the audit log with the old and new value.
 *       A change that would take `assign_roles` away from Admin is refused (409 RBAC_LOCKOUT).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role, permission]
 *             properties:
 *               role: { type: string, example: TA }
 *               permission: { type: string, example: edit_courses }
 *               granted: { type: boolean, example: true }
 *               effect: { type: string, enum: [allow, deny], nullable: true }
 *               reason: { type: string, example: "TAs help maintain course content" }
 *     responses:
 *       200: { description: "role, permission, changed, before, after, effective, resolution, auditEntry" }
 *       400: { description: "Invalid body, unknown permission or invalid effect" }
 *       401: { description: Missing or invalid token }
 *       403: { description: Lacks assign_roles }
 *       404: { description: Role not found }
 *       409: { description: "Would lock admins out (RBAC_LOCKOUT)" }
 */
router.patch("/permissions", handle(async (req, res) => {
    const body = patchSchema.parse(req.body ?? {});
    const result = await permissionService.applyChange({ ...body, actor: actorOf(req) });
    res.json({
        success: true,
        ...result,
        granted: body.granted ?? undefined,
        effect: body.effect,
        auditEntries: result.auditEntry ? [result.auditEntry] : [],
    });
}));

/**
 * @swagger
 * /api/admin/rbac/inheritance:
 *   get:
 *     summary: How permissions are inherited, per role - Admin (J15)
 *     tags: [RBAC]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       The hierarchy is Admin > Instructor > TA > Learner: each role has its own direct grants
 *       plus those of every role below it. For each role this lists what it inherits from whom,
 *       who inherits from it, its overrides and its effective permissions. Roles outside the
 *       hierarchy (Moderator) only have their own grants.
 *     responses:
 *       200: { description: "hierarchy, rule, roles[], outsideHierarchy" }
 *       401: { description: Missing or invalid token }
 *       403: { description: Lacks assign_roles }
 */
router.get("/inheritance", handle(async (req, res) => {
    await permissionService.ensureFresh();
    res.json({ success: true, data: permissionService.getInheritance() });
}));

/**
 * @swagger
 * /api/admin/rbac/override:
 *   post:
 *     summary: Set or clear an override for one role - Admin (J15)
 *     tags: [RBAC]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       An override always wins over direct and inherited grants, and applies to that role only.
 *       Example - turn Copilot off for learners but keep it for TAs and above:
 *       `{ "role": "Learner", "permission": "copilot:access", "effect": "deny" }`. Send `effect: null`
 *       to remove the override. Saved and audit-logged like every change.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role, permission, effect]
 *             properties:
 *               role: { type: string, example: Learner }
 *               permission: { type: string, example: "copilot:access" }
 *               effect: { type: string, enum: [allow, deny], nullable: true, example: deny }
 *               reason: { type: string, example: "Exam week" }
 *     responses:
 *       200: { description: "role, permission, changed, before, after, effective, resolution, auditEntry" }
 *       400: { description: "Invalid body, unknown permission or invalid effect" }
 *       401: { description: Missing or invalid token }
 *       403: { description: Lacks assign_roles }
 *       404: { description: Role not found }
 *       409: { description: "Would lock admins out (RBAC_LOCKOUT)" }
 */
router.post("/override", handle(async (req, res) => {
    const body = overrideSchema.parse(req.body ?? {});
    const result = await permissionService.applyChange({ ...body, actor: actorOf(req) });
    res.json({ success: true, ...result, effect: body.effect });
}));

/**
 * @swagger
 * /api/admin/rbac/history:
 *   get:
 *     summary: Recent permission matrix changes (audit log) - Admin (J15)
 *     tags: [RBAC]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: limit, schema: { type: integer, default: 50, maximum: 200 } }
 *     responses:
 *       200: { description: "Newest first: who changed which role and permission, old and new value, reason" }
 *       401: { description: Missing or invalid token }
 *       403: { description: Lacks assign_roles }
 */
router.get("/history", handle(async (req, res) => {
    const { limit } = historyQuery.parse(req.query ?? {});
    const data = await permissionService.getHistory({ limit });
    res.json({ success: true, data, meta: { total: data.length, limit } });
}));

module.exports = router;
