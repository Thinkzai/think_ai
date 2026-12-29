// J17: user management APIs (Admin only; role read from the database).
//
// Mounts (see app.js):
//   /api/v1/users  admin only.
//   /api/users     same API. Shared with the older forum /api/users/search
//                  (mentions for any signed-in member): a caller who is not an
//                  admin, or sends no Bearer token, is passed on to that route.
const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const c = require("../controllers/userManagementController");
const mfa = require("../controllers/mfaController");

const hasBearer = (req) => /^Bearer\s+\S+/i.test(String(req.headers.authorization || ""));
const isAdmin = (req) => ["ADMIN", "SUPERADMIN"].includes(String(req.lmsUser?.role || "").toUpperCase());
const numericId = (req, _res, next) => (/^\d+$/.test(String(req.params.id)) ? next() : next("route"));

function buildRouter({ shared }) {
    const router = express.Router();
    const adminOnly = [authenticateToken, authorizeRoles("Admin")];
    // On the shared prefix the older search route keeps serving non-admins.
    const searchGuard = shared
        ? [(req, _res, next) => (hasBearer(req) ? next() : next("route")), authenticateToken, (req, _res, next) => (isAdmin(req) ? next() : next("route"))]
        : adminOnly;
    const csvBody = express.text({ type: ["text/csv", "text/plain", "application/csv"], limit: "2mb" });

    /**
     * @swagger
     * /api/v1/users:
     *   get:
     *     summary: List users with paging and filters - Admin (J17)
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: query, name: page, schema: { type: integer, default: 1 } }
     *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
     *       - { in: query, name: q, schema: { type: string }, description: "Name, email or id" }
     *       - { in: query, name: role, schema: { type: string, enum: [Learner, Instructor, TA, Admin] } }
     *       - { in: query, name: status, schema: { type: string, enum: [active, inactive] } }
     *       - { in: query, name: sort, schema: { type: string, enum: [newest, oldest, name] } }
     *     responses:
     *       200: { description: "data is the list, meta has paging" }
     *       401: { description: Not signed in }
     *       403: { description: Not an admin }
     *   post:
     *     summary: Create a user - Admin (J17)
     *     description: Without a password the user gets an email link to set their own (also when sendInvite is true).
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [name, email]
     *             properties:
     *               name: { type: string }
     *               email: { type: string }
     *               password: { type: string, minLength: 8 }
     *               role: { type: string, enum: [Learner, Instructor, TA, Admin], default: Learner }
     *               sendInvite: { type: boolean, default: false }
     *     responses:
     *       201: { description: Created }
     *       409: { description: Email already used }
     */
    router.get("/", ...adminOnly, c.list);
    router.post("/", ...adminOnly, c.create);

    /**
     * @swagger
     * /api/v1/users/search:
     *   get:
     *     summary: Quick user search for pickers - Admin (J17)
     *     description: Exact email or id first, then names and emails that start with or contain the text.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: query, name: q, required: true, schema: { type: string, minLength: 2 } }
     *       - { in: query, name: limit, schema: { type: integer, default: 10, maximum: 50 } }
     *       - { in: query, name: role, schema: { type: string } }
     *       - { in: query, name: status, schema: { type: string, enum: [active, inactive] } }
     *     responses:
     *       200: { description: Matching users }
     *       400: { description: Search too short }
     */
    router.get("/search", ...searchGuard, c.search);

    /**
     * @swagger
     * /api/v1/users/import:
     *   post:
     *     summary: Import users from CSV - Admin (J17)
     *     description: |
     *       Columns: email (required), name, role (Learner, Instructor or TA). Up to 1000 rows.
     *       Send text/csv with options in the query string, or JSON {"csv": "...", "dryRun": true}.
     *       dryRun checks every row without creating anything. Existing emails are skipped.
     *       New users get an email link to set their password unless sendInvites is false.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: query, name: dryRun, schema: { type: boolean, default: false } }
     *       - { in: query, name: sendInvites, schema: { type: boolean, default: true } }
     *       - { in: query, name: defaultRole, schema: { type: string, default: Learner } }
     *     requestBody:
     *       required: true
     *       content:
     *         text/csv:
     *           schema: { type: string, example: "email,name,role\nasha@example.com,Asha Rao,Learner" }
     *         application/json:
     *           schema: { type: object, properties: { csv: { type: string }, dryRun: { type: boolean }, sendInvites: { type: boolean }, defaultRole: { type: string } } }
     *     responses:
     *       201: { description: "Some users created; summary + one result per row" }
     *       200: { description: Dry run or nothing new }
     *       400: { description: Bad CSV }
     */
    router.post("/import", ...adminOnly, csvBody, c.importCsv);

    /**
     * @swagger
     * /api/v1/users/{id}:
     *   get:
     *     summary: Get one user - Admin (J17)
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
     *     responses:
     *       200: { description: User }
     *       404: { description: Not found }
     *   patch:
     *     summary: Change name or email - Admin (J17)
     *     description: A new email must be verified again. Use /status and /role for those.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
     *     requestBody:
     *       content: { application/json: { schema: { type: object, properties: { name: { type: string }, email: { type: string } } } } }
     *     responses:
     *       200: { description: Updated }
     *       409: { description: Email already used }
     *   delete:
     *     summary: Delete a user without history - Admin (J17)
     *     description: Users with enrollments, payments or forum posts return 409 USER_HAS_HISTORY; deactivate them instead.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
     *     responses:
     *       200: { description: Deleted }
     *       409: { description: "Has history, or last admin" }
     */
    router.get("/:id", numericId, ...adminOnly, c.get);
    router.patch("/:id", numericId, ...adminOnly, c.update);
    router.delete("/:id", numericId, ...adminOnly, c.remove);

    /**
     * @swagger
     * /api/v1/users/{id}/status:
     *   patch:
     *     summary: Activate or deactivate a user - Admin (J17)
     *     description: Deactivation blocks login and signs the user out everywhere at once. You cannot deactivate yourself or the last active admin.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
     *     requestBody:
     *       required: true
     *       content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [active, inactive] }, reason: { type: string } } } } }
     *     responses:
     *       200: { description: Done }
     *       400: { description: Your own account }
     *       409: { description: Last active admin }
     */
    router.patch("/:id/status", numericId, ...adminOnly, c.setStatus);

    /**
     * @swagger
     * /api/v1/users/{id}/role:
     *   patch:
     *     summary: Change a user's role - Admin (J17)
     *     description: The user's current tokens stop working so the new role applies immediately. You cannot change your own role or demote the last active admin.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
     *     requestBody:
     *       required: true
     *       content: { application/json: { schema: { type: object, required: [role], properties: { role: { type: string, enum: [Learner, Instructor, TA, Admin] }, reason: { type: string } } } } }
     *     responses:
     *       200: { description: Done }
     *       409: { description: Last active admin }
     */
    router.patch("/:id/role", numericId, ...adminOnly, c.setRole);

    /**
     * @swagger
     * /api/v1/users/{id}/activity:
     *   get:
     *     summary: A user's activity timeline - Admin (J17)
     *     description: Sign-ins, enrollments, lessons, assessments, certificates, payments, forum posts and admin changes, newest first.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: path, name: id, required: true, schema: { type: integer } }
     *       - { in: query, name: limit, schema: { type: integer, default: 50, maximum: 500 } }
     *       - { in: query, name: types, schema: { type: string }, example: "login,payment,admin" }
     *     responses:
     *       200: { description: "summary, items and any unavailable sources" }
     */
    router.get("/:id/activity", numericId, ...adminOnly, c.activity);

    /**
     * @swagger
     * /api/v1/users/{id}/mfa:
     *   delete:
     *     summary: Reset a user's two-factor sign-in - Admin (J5)
     *     description: For a user who lost their phone and backup codes. Removes their authenticator secret and backup codes and signs them out everywhere. If their role requires two-factor, they set it up again at the next sign-in. You cannot reset your own. Written to the audit log.
     *     tags: [Users]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
     *     requestBody:
     *       content: { application/json: { schema: { type: object, properties: { reason: { type: string, example: "Lost phone, identity checked by call" } } } } }
     *     responses:
     *       200: { description: "Reset (data.removed false when the user had none)" }
     *       400: { description: Your own account }
     *       404: { description: User not found }
     */
    router.delete("/:id/mfa", numericId, ...adminOnly, mfa.adminReset);

    return router;
}

module.exports = { v1Router: buildRouter({ shared: false }), sharedRouter: buildRouter({ shared: true }) };
