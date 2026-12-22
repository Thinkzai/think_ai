// J10: mounted at /api/enrollments BEFORE routes/enrollmentRoutes. The legacy
// router still serves PUT /:id (admin edit page), /:id/course-access and the
// /sessions aliases.
const express = require("express");
const router = express.Router();
const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const c = require("../controllers/enrollmentApiController");

// Roles are read from the database by authenticateToken, never from the token.
const signedIn = [authenticateToken];
const adminOnly = [authenticateToken, authorizeRoles("Admin")];

/**
 * @swagger
 * tags:
 *   name: Enrollments
 *   description: J10 - enrollments with batch capacity enforcement
 * components:
 *   schemas:
 *     Enrollment:
 *       type: object
 *       properties:
 *         id: { type: integer }
 *         studentName: { type: string }
 *         studentEmail: { type: string }
 *         batchId: { type: integer }
 *         enrollmentStatus: { type: string, enum: [ENROLLED, SUSPENDED, COMPLETED, CANCELLED] }
 *         courseAccess: { type: boolean, description: "Unlocked only by a verified payment" }
 *         enrolledAt: { type: string, format: date-time }
 *         batch: { type: object }
 *     EnrollmentError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: BATCH_FULL }
 *         message: { type: string }
 *         field: { type: string, nullable: true }
 *         details: { type: object, nullable: true }
 */

/**
 * @swagger
 * /api/enrollments:
 *   get:
 *     summary: List enrollments
 *     description: Staff see all (with filters). Learners only get their own. Send page or limit to paginate.
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [ENROLLED, SUSPENDED, COMPLETED, CANCELLED] } }
 *       - { in: query, name: batchId, schema: { type: integer } }
 *       - { in: query, name: courseId, schema: { type: integer } }
 *       - { in: query, name: q, schema: { type: string }, description: "Name or email contains" }
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer, maximum: 100 } }
 *     responses:
 *       200: { description: Enrollments }
 *       401: { description: Not signed in }
 *   post:
 *     summary: Enroll a student (Admin)
 *     description: |
 *       Send studentEmail or userId, and batchId or courseId (courseId picks the first open batch).
 *       A full batch returns 409 BATCH_FULL with open alternatives, unless autoAssign is true.
 *       Course access stays locked until a verified payment.
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               studentName: { type: string }
 *               studentEmail: { type: string }
 *               userId: { type: integer }
 *               batchId: { type: integer }
 *               courseId: { type: integer }
 *               autoAssign: { type: boolean, default: false }
 *     responses:
 *       201: { description: Created, content: { application/json: { schema: { $ref: '#/components/schemas/Enrollment' } } } }
 *       400: { description: VALIDATION_ERROR }
 *       404: { description: BATCH_NOT_FOUND / COURSE_NOT_FOUND / USER_NOT_FOUND }
 *       409: { description: "BATCH_FULL, NO_SEATS, ALREADY_ENROLLED, BATCH_INACTIVE, COURSE_NOT_PUBLISHED", content: { application/json: { schema: { $ref: '#/components/schemas/EnrollmentError' } } } }
 */
router.get("/", ...signedIn, c.list);
router.post("/", ...adminOnly, c.create);

/**
 * @swagger
 * /api/enrollments/sync:
 *   post:
 *     summary: Sync enrollments with verified payments
 *     description: |
 *       Every captured payment in the payment ledger gets an enrollment with course access.
 *       Learners sync their own payments. Admins can pass userId or email, or nothing to sync everyone.
 *       Enrollments an admin cancelled are left alone.
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content: { application/json: { schema: { type: object, properties: { userId: { type: integer }, email: { type: string } } } } }
 *     responses:
 *       200: { description: "Summary: checked, created, unlocked, alreadyOk, skipped, failed" }
 */
router.post("/sync", ...signedIn, c.sync);

/**
 * @swagger
 * /api/enrollments/user/{userId}:
 *   get:
 *     summary: Enrollments of one user
 *     description: Learners can only ask for their own user id. Staff can ask for anyone.
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: userId, required: true, schema: { type: integer } }]
 *     responses:
 *       200: { description: Enrollments }
 *       403: { description: FORBIDDEN }
 *       404: { description: USER_NOT_FOUND }
 */
router.get("/user/:userId", ...signedIn, c.listForUser);

/**
 * @swagger
 * /api/enrollments/{id}:
 *   get:
 *     summary: Get one enrollment with batch seat counts
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     responses:
 *       200: { description: Enrollment }
 *       404: { description: "ENROLLMENT_NOT_FOUND (also for someone else's enrollment)" }
 *   delete:
 *     summary: Delete an enrollment (Admin)
 *     description: Only when it has no progress, submissions, attendance, notes or certificate. Otherwise cancel it.
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: ENROLLMENT_HAS_HISTORY }
 * /api/enrollments/{id}/status:
 *   patch:
 *     summary: Change enrollment status (Admin)
 *     description: |
 *       ENROLLED -> SUSPENDED, COMPLETED, CANCELLED. SUSPENDED -> ENROLLED, CANCELLED.
 *       CANCELLED -> ENROLLED (needs a free seat). COMPLETED is final.
 *       Cancelling frees the seat.
 *     tags: [Enrollments]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [status], properties: { status: { type: string, enum: [ENROLLED, SUSPENDED, COMPLETED, CANCELLED] } } } } }
 *     responses:
 *       200: { description: Updated }
 *       409: { description: INVALID_STATUS_CHANGE / BATCH_FULL / ALREADY_ENROLLED }
 */
router.get("/:id", ...signedIn, c.getOne);
router.patch("/:id/status", ...adminOnly, c.changeStatus);
router.delete("/:id", ...adminOnly, c.remove);

module.exports = router;
