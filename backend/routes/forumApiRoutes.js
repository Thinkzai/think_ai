// J14: forum APIs (Postgres community tables, real sign-in).
//
// Mounts (see app.js):
//   /api/v1/forum  always.
//   /api/forum     only when the community runs on Postgres (production or
//                  COMMUNITY_STORAGE=postgres). In local mock mode /api/forum
//                  keeps serving the in-memory demo forum, so the two never mix.
const express = require("express");
const rateLimit = require("express-rate-limit");
const { authenticateToken } = require("../middleware/lmsLegacyAccess");
const c = require("../controllers/forumApiController");

const hasBearer = (req) => /^Bearer\s+\S+/i.test(String(req.headers.authorization || ""));

// Posting limits per signed-in user (falls back to IP). Default 20 per minute.
const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: Number(process.env.FORUM_WRITE_LIMIT_PER_MINUTE) || 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `forum:${req.lmsUser?.id ?? req.ip}`,
    validate: { keyGeneratorIpFallback: false },
    handler: (_req, res) => res.status(429).json({ success: false, code: "RATE_LIMITED", message: "You are posting too fast. Please wait a minute." }),
});

function buildRouter({ passThroughDemo }) {
    const router = express.Router();
    // Without a Bearer token on the shared prefix, the older community router answers.
    if (passThroughDemo) router.use((req, _res, next) => (hasBearer(req) ? next() : next("router")));
    router.use(authenticateToken);

    /**
     * @swagger
     * /api/v1/forum/threads:
     *   get:
     *     summary: List forum threads (J14)
     *     description: Pinned first, then newest. Filter by category, tags (comma separated, all must match), solved or author.
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: query, name: page, schema: { type: integer, default: 1 } }
     *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
     *       - { in: query, name: categoryId, schema: { type: string } }
     *       - { in: query, name: tags, schema: { type: string }, example: "java,arrays" }
     *       - { in: query, name: solved, schema: { type: boolean } }
     *       - { in: query, name: sort, schema: { type: string, enum: [newest, recently-active, votes] } }
     *     responses:
     *       200: { description: "data is the list, meta has paging" }
     *       401: { description: Not signed in }
     *   post:
     *     summary: Start a thread (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [title, body]
     *             properties:
     *               title: { type: string, minLength: 5, maxLength: 150 }
     *               body: { type: string, minLength: 10, maxLength: 5000 }
     *               tags: { type: array, items: { type: string }, maxItems: 6 }
     *               categoryId: { type: string }
     *     responses:
     *       201: { description: Created thread }
     *       400: { description: Invalid input }
     *       403: { description: Banned or muted }
     *       429: { description: Posting too fast }
     */
    router.get("/threads", c.listThreads);
    router.post("/threads", writeLimiter, c.createThread);

    /**
     * @swagger
     * /api/v1/forum/threads/{id}:
     *   get:
     *     summary: Get one thread (J14)
     *     description: Counts a view. Includes bookmarked and canEdit for the caller.
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     responses:
     *       200: { description: Thread }
     *       404: { description: Not found or removed }
     *   patch:
     *     summary: Edit a thread - author or moderator (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               title: { type: string }
     *               body: { type: string }
     *               tags: { type: array, items: { type: string } }
     *               categoryId: { type: string, nullable: true }
     *     responses:
     *       200: { description: Updated thread }
     *       403: { description: Not the author }
     *   delete:
     *     summary: Delete a thread - author or moderator (J14)
     *     description: The thread is hidden, not erased, so moderation history stays.
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     responses:
     *       200: { description: Deleted }
     *       403: { description: Not the author }
     */
    router.get("/threads/:id", c.getThread);
    router.patch("/threads/:id", writeLimiter, c.updateThread);
    router.delete("/threads/:id", c.deleteThread);

    /**
     * @swagger
     * /api/v1/forum/threads/{id}/replies:
     *   get:
     *     summary: List replies, oldest first (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     responses:
     *       200: { description: Replies }
     *   post:
     *     summary: Reply to a thread (J14)
     *     description: Optional parentId answers another reply. The thread author is notified.
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [body]
     *             properties:
     *               body: { type: string, minLength: 2, maxLength: 5000 }
     *               parentId: { type: string }
     *     responses:
     *       201: { description: Created reply }
     *       404: { description: Thread not found }
     */
    router.get("/threads/:id/replies", c.listReplies);
    router.post("/threads/:id/replies", writeLimiter, c.createReply);

    /**
     * @swagger
     * /api/v1/forum/threads/{id}/solved:
     *   patch:
     *     summary: Mark a thread solved or unsolved - author or moderator (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     requestBody:
     *       required: true
     *       content: { application/json: { schema: { type: object, required: [solved], properties: { solved: { type: boolean } } } } }
     *     responses:
     *       200: { description: Updated thread }
     *       403: { description: Not the author }
     */
    router.patch("/threads/:id/solved", c.setSolved);

    /**
     * @swagger
     * /api/v1/forum/tags:
     *   get:
     *     summary: Tags with the number of visible threads, most used first (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: query, name: q, schema: { type: string }, description: "Filter by part of the name" }]
     *     responses:
     *       200: { description: Tags }
     */
    router.get("/tags", c.listTags);

    /**
     * @swagger
     * /api/v1/forum/search:
     *   get:
     *     summary: Search threads by title, body, tag or reply text (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters:
     *       - { in: query, name: q, required: true, schema: { type: string, minLength: 2 } }
     *       - { in: query, name: tags, schema: { type: string } }
     *       - { in: query, name: categoryId, schema: { type: string } }
     *       - { in: query, name: solved, schema: { type: boolean } }
     *       - { in: query, name: page, schema: { type: integer } }
     *       - { in: query, name: limit, schema: { type: integer } }
     *     responses:
     *       200: { description: "Matches, each with matchedIn: title | body | tag | reply" }
     *       400: { description: Search too short }
     */
    router.get("/search", c.search);

    /**
     * @swagger
     * /api/v1/forum/flags:
     *   post:
     *     summary: Flag a thread or reply for moderators (J14)
     *     description: One flag per person per post. 3 open flags mark it for review; 5 hide it automatically.
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [type, id, reason]
     *             properties:
     *               type: { type: string, enum: [thread, reply] }
     *               id: { type: string }
     *               reason: { type: string, minLength: 3, maxLength: 300 }
     *     responses:
     *       201: { description: Flag recorded }
     *       200: { description: You already flagged this post }
     *       400: { description: "Invalid, or your own post" }
     *   get:
     *     summary: Moderator review queue (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     responses:
     *       200: { description: Flagged posts with report counts }
     *       403: { description: Not a moderator }
     */
    router.post("/flags", writeLimiter, c.flag);
    router.get("/flags", c.flagQueue);

    /**
     * @swagger
     * /api/v1/forum/posts/{id}/action:
     *   patch:
     *     summary: Moderator action on a thread or reply (J14)
     *     description: hide, show, delete, resolve (clear flags), pin or unpin (threads). Every action is written to the forum audit log.
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required: [type, action]
     *             properties:
     *               type: { type: string, enum: [thread, reply] }
     *               action: { type: string, enum: [hide, show, delete, resolve, pin, unpin] }
     *               reason: { type: string }
     *     responses:
     *       200: { description: Done }
     *       403: { description: Not a moderator }
     *       404: { description: Not found }
     */
    router.patch("/posts/:id/action", c.postAction);

    /**
     * @swagger
     * /api/v1/forum/bookmarks:
     *   post:
     *     summary: Bookmark a thread (J14)
     *     description: Bookmarking twice is safe (200 with created false).
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     requestBody:
     *       required: true
     *       content: { application/json: { schema: { type: object, required: [threadId], properties: { threadId: { type: string } } } } }
     *     responses:
     *       201: { description: Bookmarked }
     *       200: { description: Already bookmarked }
     *       404: { description: Thread not found }
     *   get:
     *     summary: My bookmarks, newest first (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     responses:
     *       200: { description: Bookmarks with the thread }
     * /api/v1/forum/bookmarks/{threadId}:
     *   delete:
     *     summary: Remove a bookmark (J14)
     *     tags: [Forum]
     *     security: [{ bearerAuth: [] }]
     *     parameters: [{ in: path, name: threadId, required: true, schema: { type: string } }]
     *     responses:
     *       200: { description: Removed }
     *       404: { description: Not bookmarked }
     */
    router.post("/bookmarks", c.addBookmark);
    router.get("/bookmarks", c.listBookmarks);
    router.delete("/bookmarks/:threadId", c.removeBookmark);

    return router;
}

module.exports = {
    v1Router: buildRouter({ passThroughDemo: false }),
    sharedRouter: buildRouter({ passThroughDemo: true }),
};
