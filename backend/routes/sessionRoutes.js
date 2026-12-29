// J8: live session API. Mounted at /api/v1 and /api, so every path below is
// served as /api/v1/sessions/... and /api/sessions/...
const express = require("express");
const router = express.Router();
const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const { internalCallbackAuth } = require("../middleware/internalCallbackAuth");
const sessionController = require("../controllers/sessionController");

// Roles are read from the database by authenticateToken, never from the token.
const signedIn = [authenticateToken];
const adminOnly = [authenticateToken, authorizeRoles("Admin")];
const sessionStaff = [authenticateToken, authorizeRoles("Admin", "Instructor")];

/**
 * @swagger
 * tags:
 *   name: Sessions
 *   description: Live sessions (J8). Same data as Live Studio (/api/studio). Jitsi room JWTs for joining.
 * components:
 *   schemas:
 *     LiveSession:
 *       type: object
 *       properties:
 *         id: { type: string, format: uuid }
 *         title: { type: string, example: "Java OOP - Live Q&A" }
 *         description: { type: string, nullable: true }
 *         hostId: { type: string, example: "12" }
 *         status: { type: string, enum: [scheduled, live, ended] }
 *         scheduledAt: { type: string, format: date-time, nullable: true }
 *         durationMinutes: { type: integer, nullable: true }
 *         batchId: { type: integer, nullable: true, description: "J18: batch whose learners attendance is tracked" }
 *         startedAt: { type: string, format: date-time, nullable: true }
 *         endedAt: { type: string, format: date-time, nullable: true }
 *         room: { type: string, example: "thinkz-3f2c..." }
 *         hasRecording: { type: boolean }
 *         attendeeCount: { type: integer }
 *     SessionError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: SESSION_NOT_LIVE }
 *         message: { type: string }
 *         field: { type: string }
 */

/**
 * @swagger
 * /api/v1/sessions:
 *   post:
 *     summary: Create a live session (Admin or Instructor)
 *     description: The caller becomes the host. An admin may pass hostId to schedule it for an instructor.
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string, minLength: 3, example: "Java OOP - Live Q&A" }
 *               description: { type: string }
 *               scheduledAt: { type: string, format: date-time, example: "2026-12-24T10:00:00Z" }
 *               durationMinutes: { type: integer, minimum: 5, maximum: 600, example: 60 }
 *               hostId: { type: string, description: "Admin only" }
 *               batchId: { type: integer, example: 10, description: "J18: link the class to a batch so attendance is taken automatically" }
 *     responses:
 *       201: { description: Created, content: { application/json: { schema: { type: object, properties: { success: { type: boolean }, data: { $ref: '#/components/schemas/LiveSession' } } } } } }
 *       400: { description: Validation error, content: { application/json: { schema: { $ref: '#/components/schemas/SessionError' } } } }
 *       401: { description: Not signed in }
 *       403: { description: Not an admin or instructor }
 *   get:
 *     summary: List live sessions
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [scheduled, live, ended] } }
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 20 } }
 *     responses:
 *       200: { description: "Sessions with pagination { page, limit, total, totalPages }" }
 *       401: { description: Not signed in }
 */
router.post("/sessions", ...sessionStaff, sessionController.createSession);
router.get("/sessions", ...signedIn, sessionController.getSessions);

/**
 * @swagger
 * /api/v1/sessions/callback/recording:
 *   post:
 *     summary: Jibri recording-ready webhook
 *     description: "Service-to-service only: send the x-recording-callback-secret header (RECORDING_CALLBACK_SECRET). User tokens are not accepted."
 *     tags: [Sessions]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [sessionId, recordingUrl]
 *             properties:
 *               sessionId: { type: string }
 *               recordingUrl: { type: string, example: "https://recordings-prod.s3.ap-south-1.amazonaws.com/thinkz-abc.mp4" }
 *     responses:
 *       200: { description: Saved }
 *       400: { description: Validation error }
 *       401: { description: Missing or wrong callback secret }
 *       404: { description: Session not found }
 *       503: { description: Callback secret not configured }
 */
router.post("/sessions/callback/recording", internalCallbackAuth("recording"), sessionController.saveRecordingCallback);

// Admin: push a started/ended notification again.
router.post("/sessions/broadcast", ...adminOnly, sessionController.broadcastSessionEvent);

/**
 * @swagger
 * /api/v1/sessions/{id}:
 *   get:
 *     summary: Get one live session
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses:
 *       200: { description: The session }
 *       404: { description: SESSION_NOT_FOUND }
 */
router.get("/sessions/:id", ...signedIn, sessionController.getSessionById);

/**
 * @swagger
 * /api/v1/sessions/{id}/start:
 *   patch:
 *     summary: Start a session (scheduled -> live)
 *     description: Admin, or the instructor who hosts it. Starting a live session again is a no-op. Also accepts POST.
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses:
 *       200: { description: Started (or already live) }
 *       403: { description: Not the host instructor or an admin }
 *       404: { description: SESSION_NOT_FOUND }
 *       409: { description: SESSION_ENDED }
 */
router.route("/sessions/:id/start")
    .patch(...sessionStaff, sessionController.startSession)
    .post(...sessionStaff, sessionController.startSession);

/**
 * @swagger
 * /api/v1/sessions/{id}/end:
 *   patch:
 *     summary: End a session (-> ended)
 *     description: Admin, or the instructor who hosts it. Marks everyone offline and records endedAt and the duration.
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses:
 *       200: { description: Ended (or already ended) }
 *       403: { description: Not the host instructor or an admin }
 *       404: { description: SESSION_NOT_FOUND }
 */
router.patch("/sessions/:id/end", ...sessionStaff, sessionController.endSession);

/**
 * @swagger
 * /api/v1/sessions/{id}/attendance:
 *   post:
 *     summary: Mark attendance while the session is live
 *     description: With no body, marks the signed-in user. Staff (Admin, Instructor, TA) may send userId to mark someone else.
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId: { type: integer }
 *               userName: { type: string }
 *     responses:
 *       201: { description: "Marked; returns attendeeCount" }
 *       403: { description: A learner tried to mark someone else }
 *       404: { description: Session or user not found }
 *       409: { description: SESSION_NOT_LIVE }
 */
router.post("/sessions/:id/attendance", ...signedIn, sessionController.markAttendance);

/**
 * @swagger
 * /api/v1/sessions/{id}/recording:
 *   get:
 *     summary: Recording status and link
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses:
 *       200: { description: "status is READY, PROCESSING, RECORDING_IN_PROGRESS or NOT_AVAILABLE" }
 *       404: { description: SESSION_NOT_FOUND }
 */
router.get("/sessions/:id/recording", ...signedIn, sessionController.getRecording);

/**
 * @swagger
 * /api/v1/sessions/{id}/join-token:
 *   post:
 *     summary: Jitsi room JWT for the signed-in user
 *     description: >
 *       Learners can join only while the session is live; the host and admins can open the room early.
 *       Admins and the host instructor join as moderators. Token lifetime is 2 hours (JITSI_TOKEN_TTL_SECONDS).
 *       Also accepts GET.
 *     tags: [Sessions]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses:
 *       200: { description: "{ token, room, domain, url, moderator, expiresAt }" }
 *       401: { description: Not signed in }
 *       404: { description: SESSION_NOT_FOUND }
 *       409: { description: "SESSION_NOT_LIVE or SESSION_ENDED" }
 *       503: { description: "JITSI_NOT_CONFIGURED (JITSI_DOMAIN, JITSI_APP_ID, JITSI_JWT_SECRET)" }
 */
router.route("/sessions/:id/join-token")
    .post(...signedIn, sessionController.getJoinToken)
    .get(...signedIn, sessionController.getJoinToken);

module.exports = router;
