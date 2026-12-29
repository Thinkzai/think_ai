// J13: notification APIs for LMS accounts.
//
// Mounts (see app.js):
//   /api/v1/notifications  strict: always requires a signed-in user
//   /api/notifications     mounted BEFORE the older forum/demo routers. A request
//                          without a Bearer token, or with a forum id such as
//                          "n1"/"u1", is passed on to those routers unchanged.
//   /api/users             only numeric ids; "u1" style ids go to the forum router.
const express = require("express");
const { authenticateToken } = require("../middleware/lmsLegacyAccess");
const c = require("../controllers/notificationApiController");

const hasBearer = (req) => /^Bearer\s+\S+/i.test(String(req.headers.authorization || ""));
const isNumericId = (value) => /^\d+$/.test(String(value || ""));

/** Old routers keep serving demo calls (no Bearer token) on the shared prefix. */
const lmsCallerOnly = (req, _res, next) => (hasBearer(req) ? next() : next("route"));
const numericIdOnly = (req, _res, next) => (isNumericId(req.params.id) ? next() : next("route"));

function buildNotificationsRouter({ passThroughDemo }) {
    const router = express.Router();
    // Guards sit on each J13 route (not router.use), so the older routes that
    // share /api/notifications (preferences/:userId, queue/status, device-token)
    // are never touched by this router.
    const guard = passThroughDemo ? [lmsCallerOnly, authenticateToken] : [authenticateToken];

    /**
     * @swagger
     * /api/v1/notifications:
     *   get:
     *     summary: List my notifications (J13)
     *     description: Newest first. `data` is the list; `meta` has paging and the unread count. Also served at /api/notifications.
     *     tags: [Notifications]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
     *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 20 } }
     *       - { in: query, name: unreadOnly, schema: { type: boolean, default: false } }
     *       - { in: query, name: category, schema: { type: string, enum: [courseUpdates, forumReplies, paymentAlerts, systemAnnouncements, liveSessions] } }
     *     responses:
     *       200: { description: Notifications }
     *       400: { description: Invalid query }
     *       401: { description: Not signed in }
     */
    router.get("/", ...guard, c.list);

    /**
     * @swagger
     * /api/v1/notifications/unread-count:
     *   get:
     *     summary: Number of unread notifications, for the bell badge (J13)
     *     tags: [Notifications]
     *     security: [{ bearerAuth: [] }]
     *     responses:
     *       200: { description: "{ unreadCount }" }
     *       401: { description: Not signed in }
     */
    router.get("/unread-count", ...guard, c.unreadCount);

    /**
     * @swagger
     * /api/v1/notifications/read-all:
     *   patch:
     *     summary: Mark all my notifications read (J13)
     *     description: Optional body `{ category }` marks only that category.
     *     tags: [Notifications]
     *     security: [{ bearerAuth: [] }]
     *     responses:
     *       200: { description: "{ marked, unreadCount }" }
     *       401: { description: Not signed in }
     */
    router.patch("/read-all", ...guard, c.markAllRead);

    /**
     * @swagger
     * /api/v1/notifications/{id}/read:
     *   patch:
     *     summary: Mark one of my notifications read (J13)
     *     description: Someone else's notification returns 404. Marking twice is safe.
     *     tags: [Notifications]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: path, name: id, required: true, schema: { type: integer } }
     *     responses:
     *       200: { description: "The notification, plus the new unread count" }
     *       401: { description: Not signed in }
     *       404: { description: Not found }
     */
    router.patch("/:id/read", ...(passThroughDemo ? [numericIdOnly] : []), ...guard, c.markRead);

    return router;
}

function buildUsersRouter() {
    const router = express.Router();

    /**
     * @swagger
     * /api/users/{id}/notification-preferences:
     *   get:
     *     summary: Get a user's notification preferences (J13)
     *     description: The user themself or an admin. Returns defaults if nothing was saved yet. Also served under /api/v1/users.
     *     tags: [Notifications]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: path, name: id, required: true, schema: { type: integer } }
     *     responses:
     *       200: { description: Preferences }
     *       401: { description: Not signed in }
     *       403: { description: Someone else's preferences }
     *       404: { description: User not found }
     *   patch:
     *     summary: Change a user's notification preferences (J13)
     *     description: 'Send only what changes, for example {"emailEnabled": false, "categories": {"forumReplies": false}}.'
     *     tags: [Notifications]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: path, name: id, required: true, schema: { type: integer } }
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               inAppEnabled: { type: boolean }
     *               emailEnabled: { type: boolean }
     *               pushEnabled: { type: boolean }
     *               smsEnabled: { type: boolean }
     *               categories:
     *                 type: object
     *                 properties:
     *                   courseUpdates: { type: boolean }
     *                   forumReplies: { type: boolean }
     *                   paymentAlerts: { type: boolean }
     *                   systemAnnouncements: { type: boolean }
     *                   liveSessions: { type: boolean }
     *     responses:
     *       200: { description: Saved preferences }
     *       400: { description: Invalid or empty body }
     *       401: { description: Not signed in }
     *       403: { description: Someone else's preferences }
     */
    router.get("/:id/notification-preferences", numericIdOnly, authenticateToken, c.getPreferences);
    router.patch("/:id/notification-preferences", numericIdOnly, authenticateToken, c.updatePreferences);
    return router;
}

module.exports = {
    v1Router: buildNotificationsRouter({ passThroughDemo: false }),
    sharedRouter: buildNotificationsRouter({ passThroughDemo: true }),
    usersRouter: buildUsersRouter(),
};
