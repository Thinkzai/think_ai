/*
 * Thinkz Copilot HTTP API (J-02 chat, J-07 generate, J-08 hint, J-09 docs).
 *
 * Every route: strict JWT auth (401) -> RBAC "copilot:access" (403) ->
 * rate limit (429) -> input validation (400) -> provider call.
 * The OpenAPI blocks below are the source of /api-docs and are checked
 * against the code by test/copilot/openapi.test.js.
 */
const express = require("express");
const crypto = require("crypto");
const { z } = require("zod");

const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const requirePermission = require("../middleware/requirePermission");
const copilot = require("../services/copilot/copilotService");
const { CopilotError } = require("../services/copilot/llmClient");
const { limiters, tierOf, chatLimiterFor } = require("../services/copilot/rateLimiter");
const aiAssistLog = require("../services/copilot/aiAssistLog");
const db = require("../config/database");
const { createForumSummaryService } = require("../services/copilot/forumSummaryService");
const { createForumCache } = require("../src/services/forum/perf/forumRedisCache");
const { streamChat } = require("../services/copilot/llmClient");
const { createFeedbackService, tryRecordResponse } = require("../services/copilot/feedbackService");

// The default export remains unmanaged. A managed instance can be created
// explicitly after all policy dependencies and migrations are ready.
function createCopilotRouter({ managed } = {}) {
const router = express.Router();
const configGate = feature => managed ? managed.httpGate(feature) : (_req, _res, next) => next();

// ------------------------------------------------------------
// Validation
// ------------------------------------------------------------
const sessionId = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "sessionId may contain letters, digits, _ and - only");

const chatSchema = z.object({
    question: z.string().trim().min(1, "question is required").max(2000, "question must be at most 2000 characters"),
    videoTimestamp: z.number().finite().nonnegative().optional(),
    contextType: z.enum(copilot.CONTEXT_TYPES, { message: `contextType must be one of: ${copilot.CONTEXT_TYPES.join(", ")}` }),
    lessonId: z.coerce.number().int().positive("lessonId must be a positive integer").optional(),
    videoTimestampSeconds: z.number().int().min(0).max(86400).optional(),
    sessionId: sessionId.optional(),
    stream: z.boolean().optional(),
}).refine((value) => value.videoTimestampSeconds === undefined || (value.contextType === 'lesson' && value.lessonId !== undefined), { message: 'Video timestamp requires a lesson.', path: ['videoTimestampSeconds'] });

const hintSchema = z.object({
    codeSnippet: z.string({ message: "codeSnippet is required" }).min(1, "codeSnippet is required").max(20000, "codeSnippet must be at most 20000 characters"),
    errorOutput: z.string().max(5000, "errorOutput must be at most 5000 characters").optional(),
    questionContext: z.string().max(4000, "questionContext must be at most 4000 characters").optional(),
    language: z.string({ message: `language is required (one of: ${copilot.LANGUAGES.join(", ")})` })
        .transform((value, ctx) => {
            const language = copilot.normalizeLanguage(value);
            if (!language) ctx.addIssue({ code: "custom", message: `language must be one of: ${copilot.LANGUAGES.join(", ")}` });
            return language;
        }),
    sessionId: sessionId.optional(),
});

const generateSchema = z.object({
    topic: z.string({ message: "topic is required" }).trim().min(3, "topic must be at least 3 characters").max(300, "topic must be at most 300 characters"),
    contentType: z.enum(copilot.DRAFT_TYPES, { message: `contentType must be one of: ${copilot.DRAFT_TYPES.join(", ")}` }),
    additionalContext: z.string().max(4000, "additionalContext must be at most 4000 characters").optional(),
});

const validate = (schema, extra = () => ({})) => (req, res, next) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
        const issue = result.error.issues[0];
        return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, field: issue.path.join(".") || undefined, ...extra(issue) });
    }
    req.input = result.data;
    return next();
};

// ------------------------------------------------------------
// Rate limiting (shared with the Socket.IO namespace)
// ------------------------------------------------------------
const rateLimit = (limiterOf, keyOf) => (req, res, next) => {
    const result = limiterOf(req).hit(keyOf(req));
    res.setHeader("RateLimit-Limit", String(result.limit));
    res.setHeader("RateLimit-Remaining", String(result.remaining));
    req.rateLimit = result;
    if (!result.allowed) {
        const retryAfter = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        res.setHeader("Retry-After", String(retryAfter));
        return res.status(429).json({
            success: false,
            code: "RATE_LIMITED",
            message: "Too many copilot requests. Please wait and try again.",
            limit: result.limit,
            retryAfterSeconds: retryAfter,
        });
    }
    return next();
};
const byUser = (req) => `user:${req.lmsUser.id}`;

/**
 * A hint session is the sessionId sent by the playground, else the exercise
 * (questionContext), else one default session per user. Never the code itself,
 * which changes on every attempt and would reset the limit.
 */
const hintSessionOf = (req) =>
    req.input.sessionId ||
    (req.input.questionContext
        ? `q-${crypto.createHash("sha256").update(req.input.questionContext).digest("hex").slice(0, 16)}`
        : "default");

const gate = [authenticateToken, requirePermission("copilot:access")];
// Summary generation can proceed without Redis; avoid accumulating queued
// cache commands while its Redis connection is unavailable.
const summaryCache = createForumCache({ ttlMs: 3600000, disableOfflineQueue: true });
const summarizeForum = createForumSummaryService({ db, cache: summaryCache, streamChat });
const feedbackService = createFeedbackService(db);
const responseIdentity = async (userId, feature, latencyMs, usage) => {
    if (process.env.COPILOT_FEEDBACK_ENABLED !== 'true') return {};
    const responseId = await tryRecordResponse(feedbackService, userId, feature, latencyMs, usage);
    return responseId ? { responseId } : {};
};
router.post('/forum/:threadId/summary', ...gate, rateLimit((req) => chatLimiterFor(req.lmsUser), byUser), async (req, res, next) => {
    try {
        const communityUser = await db.communityUser.findUnique({ where: { id: String(req.lmsUser.id) }, select: { banned: true } });
        if (communityUser?.banned) return res.status(403).json({ success: false, message: 'This account cannot access the community.' });
        return next();
    } catch (error) { return sendError(res, error); }
}, configGate('summarize'), async (req, res) => {
    try {
        const result = await summarizeForum(req.params.threadId, undefined, req.copilotSettings);
        if (result.status !== 200) return res.status(result.status).json({ success: false, message: result.message });
        const identity = await responseIdentity(req.lmsUser.id, 'summarize', undefined, result.usage);
        return res.json({ success: true, data: { summary: result.summary, cached: result.cached, aiGenerated: true, ...identity } });
    } catch (error) { return sendError(res, error); }
});

const privateDraftSchema = z.object({
    topic: z.string().trim().min(3).max(300),
    contentType: z.enum(copilot.DRAFT_TYPES),
    content: z.string().trim().min(1).max(100000),
});
const instructorGate = [...gate, authorizeRoles("Admin", "Instructor")];
router.get("/drafts", ...instructorGate, async (req, res, next) => {
    try {
        const drafts = await db.copilotPrivateDraft.findMany({ where: { ownerId: req.lmsUser.id }, orderBy: { updatedAt: "desc" }, take: 100 });
        return res.json({ success: true, data: drafts });
    } catch (error) { return next(error); }
});
router.post("/drafts", ...instructorGate, validate(privateDraftSchema), async (req, res, next) => {
    try {
        const draft = await db.copilotPrivateDraft.create({ data: { ...req.input, ownerId: req.lmsUser.id, aiDrafted: true } });
        return res.status(201).json({ success: true, data: draft });
    } catch (error) { return next(error); }
});

function sendError(res, error) {
    if (error instanceof CopilotError) {
        return res.status(error.status === 499 ? 400 : error.status).json({ success: false, code: error.code, message: error.message });
    }
    console.error("[copilot] unexpected error:", error);
    return res.status(500).json({ success: false, code: "COPILOT_INTERNAL_ERROR", message: "Copilot request failed." });
}

const wantsStream = (req) =>
    req.input.stream !== undefined ? req.input.stream : !/application\/json/.test(req.headers.accept || "") || /text\/event-stream/.test(req.headers.accept || "");

/**
 * @swagger
 * tags:
 *   name: Copilot
 *   description: |
 *     Thinkz AI Copilot. Every endpoint needs a Bearer JWT (401 without one)
 *     and the `copilot:access` RBAC permission (403 without it). The permission
 *     is granted to Learner and inherited by TA, Instructor and Admin; admins
 *     can override it per role via `PATCH /api/admin/rbac/permissions`.
 *
 *     | Endpoint | Rate limit | Extra RBAC |
 *     |---|---|---|
 *     | POST /api/copilot/chat | 20 req/min per user (free), 100 req/min (premium) | - |
 *     | POST /api/copilot/hint | 5 hints per hint session | - |
 *     | POST /api/copilot/generate | 10 req/min per user | Instructor or Admin |
 *
 *     Exceeding a limit returns 429 with a `Retry-After` header.
 *     Premium tier: roles in `COPILOT_PREMIUM_ROLES` (default Admin, Instructor)
 *     or emails in `COPILOT_PREMIUM_EMAILS`.
 * components:
 *   schemas:
 *     CopilotError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: VALIDATION_ERROR }
 *         message: { type: string, example: "contextType must be one of: lesson, code, forum, dashboard, instructor, general" }
 *         field: { type: string, example: contextType }
 *     CopilotRateLimited:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: RATE_LIMITED }
 *         message: { type: string, example: "Too many copilot requests. Please wait and try again." }
 *         limit: { type: integer, example: 20 }
 *         retryAfterSeconds: { type: integer, example: 42 }
 *   responses:
 *     CopilotUnauthorized:
 *       description: Missing or invalid Bearer token
 *       content:
 *         application/json:
 *           example: { success: false, code: AUTH_REQUIRED, message: "Please sign in to continue." }
 *     CopilotForbidden:
 *       description: Role lacks the copilot:access permission
 *       content:
 *         application/json:
 *           example: { success: false, code: PERMISSION_DENIED, message: "Your role does not have the \"copilot:access\" permission.", requiredPermission: "copilot:access" }
 *     CopilotRateLimited:
 *       description: Rate limit exceeded
 *       headers:
 *         Retry-After: { description: Seconds until the window resets, schema: { type: integer } }
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CopilotRateLimited' }
 *     CopilotUnavailable:
 *       description: Copilot not configured, or the LLM provider is busy or unreachable
 *       content:
 *         application/json:
 *           example: { success: false, code: COPILOT_NOT_CONFIGURED, message: "Copilot is not configured on this server." }
 */

/**
 * @swagger
 * /api/copilot/chat:
 *   post:
 *     summary: Ask the copilot a question (streams tokens via Server-Sent Events)
 *     tags: [Copilot]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **RBAC:** `copilot:access`. **Rate limit:** 20 req/min (free), 100 req/min (premium).
 *
 *       Streams the answer as `text/event-stream` by default. Events:
 *       `meta` {requestId, sessionId, contextType, tier}, `token` {token, index},
 *       `done` {tokenCount, promptTokens, completionTokens, latencyMs, firstTokenLatencyMs},
 *       `error` {code, message}. Token count and latency are only known once
 *       the answer ends, so in stream mode they arrive in the `done` event and
 *       as HTTP trailers `X-Token-Count` / `X-Latency-Ms` / `X-First-Token-Ms`.
 *       Send `"stream": false` (or `Accept: application/json`) for one JSON
 *       response carrying `X-Token-Count` and `X-Latency-Ms` as headers.
 *       With `lessonId`, learners must be enrolled in that lesson's course.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [question, contextType]
 *             properties:
 *               question: { type: string, minLength: 1, maxLength: 2000, example: "Why does my loop run one time too many?" }
 *               contextType: { type: string, enum: [lesson, code, forum, dashboard, instructor, general], example: lesson }
 *               lessonId: { type: integer, minimum: 1, example: 1 }
 *               videoTimestampSeconds: { type: integer, minimum: 0, maximum: 86400, description: Playback position in seconds; requires lesson context and lessonId. }
 *               sessionId: { type: string, pattern: "^[A-Za-z0-9_-]+$", maxLength: 64, example: "player-42" }
 *               stream: { type: boolean, default: true }
 *           examples:
 *             lesson:
 *               summary: Question about a lesson (streamed)
 *               value: { question: "Can you explain this lesson's main idea in simple words?", contextType: lesson, lessonId: 1 }
 *             json:
 *               summary: Single JSON response (try-it-out friendly)
 *               value: { question: "What is a closure?", contextType: general, stream: false }
 *     responses:
 *       200:
 *         description: Streamed answer (text/event-stream), or JSON when stream=false
 *         headers:
 *           X-Token-Count: { description: "Completion tokens (header in JSON mode, trailer in stream mode)", schema: { type: integer } }
 *           X-Latency-Ms: { description: "Total latency in ms (header in JSON mode, trailer in stream mode)", schema: { type: integer } }
 *           X-Copilot-Tier: { description: "free or premium", schema: { type: string } }
 *           RateLimit-Remaining: { description: Requests left in this window, schema: { type: integer } }
 *         content:
 *           text/event-stream:
 *             example: "event: meta\ndata: {\"requestId\":\"â€¦\",\"sessionId\":\"player-42\",\"contextType\":\"lesson\",\"tier\":\"free\"}\n\nevent: token\ndata: {\"token\":\"Hello\",\"index\":0}\n\nevent: done\ndata: {\"tokenCount\":42,\"latencyMs\":1830}\n\n"
 *           application/json:
 *             example: { success: true, data: { answer: "A closure isâ€¦", tokenCount: 42, latencyMs: 1830, firstTokenLatencyMs: 310, sessionId: "player-42", tier: free } }
 *       400:
 *         description: Invalid input (Zod validation)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CopilotError' }
 *             example: { success: false, code: VALIDATION_ERROR, message: "contextType must be one of: lesson, code, forum, dashboard, instructor, general", field: contextType }
 *       401: { $ref: '#/components/responses/CopilotUnauthorized' }
 *       403: { $ref: '#/components/responses/CopilotForbidden' }
 *       404: { description: Lesson not found }
 *       429: { $ref: '#/components/responses/CopilotRateLimited' }
 *       503: { $ref: '#/components/responses/CopilotUnavailable' }
 */
router.post("/chat", ...gate, rateLimit((req) => chatLimiterFor(req.lmsUser), byUser), validate(chatSchema), configGate('chat'), async (req, res) => {
    const requestId = crypto.randomUUID();
    const session = req.input.sessionId || crypto.randomUUID();
    const tier = tierOf(req.lmsUser);
    res.setHeader("X-Copilot-Tier", tier);
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });

    if (!wantsStream(req)) {
        try {
            const result = await copilot.streamAnswer({ user: req.lmsUser, input: req.input, signal: controller.signal, modelOverride: req.copilotSettings?.model });
            const identity = await responseIdentity(req.lmsUser.id, 'chat', result.latencyMs, { promptTokens: result.promptTokens, completionTokens: result.completionTokens });
            res.setHeader("X-Request-Id", requestId);
            res.setHeader("X-Token-Count", String(result.tokenCount));
            res.setHeader("X-Latency-Ms", String(result.latencyMs));
            const { responseId: interactionId, ...answerResult } = result;
            return res.json({ success: true, data: { ...answerResult, ...(interactionId ? { interactionId } : {}), sessionId: session, requestId, tier, ...identity } });
        } catch (error) {
            return sendError(res, error);
        }
    }

    // Context errors (404/403) should be plain HTTP errors, so headers are
    // only sent with the first event.
    let headersSent = false;
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const openStream = () => {
        if (headersSent) return;
        headersSent = true;
        res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
            "X-Request-Id": requestId,
            Trailer: "X-Token-Count, X-Latency-Ms, X-First-Token-Ms",
        });
        send("meta", { requestId, sessionId: session, contextType: req.input.contextType, tier });
    };

    try {
        const result = await copilot.streamAnswer({
            user: req.lmsUser,
            input: req.input,
            signal: controller.signal,
            modelOverride: req.copilotSettings?.model,
            onToken: (token, index) => {
                openStream();
                send("token", { token, index });
            },
        });
        openStream();
        const { answer, responseId: interactionId, ...stats } = result;
        const identity = await responseIdentity(req.lmsUser.id, 'chat', result.latencyMs, { promptTokens: result.promptTokens, completionTokens: result.completionTokens });
        send("done", { ...stats, ...(interactionId ? { interactionId } : {}), sessionId: session, ...identity });
        res.addTrailers({
            "X-Token-Count": String(result.tokenCount),
            "X-Latency-Ms": String(result.latencyMs),
            "X-First-Token-Ms": String(result.firstTokenLatencyMs ?? ""),
        });
        return res.end();
    } catch (error) {
        if (!headersSent) return sendError(res, error);
        if (!res.writableEnded) {
            const safe = error instanceof CopilotError ? error : new CopilotError(500, "COPILOT_INTERNAL_ERROR", "Copilot request failed.");
            send("error", { code: safe.code, message: safe.message });
            return res.end();
        }
    }
});

/**
 * @swagger
 * /api/copilot/hint:
 *   post:
 *     summary: Get a hint for a playground coding exercise (guidance only, never a full solution)
 *     tags: [Copilot]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **RBAC:** `copilot:access`. **Rate limit:** 5 hints per hint session.
 *       A session is `sessionId` when sent, otherwise the exercise (`questionContext`).
 *
 *       Languages: python, javascript, java, cpp (aliases js, py, c++ accepted).
 *       Any code block longer than 3 lines, and any unfenced function, method
 *       or program definition, is removed from the hint (`redacted: true`).
 *       Every hint is logged with `ai_assisted` metadata (no code or hint text stored).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [codeSnippet, language]
 *             properties:
 *               codeSnippet: { type: string, maxLength: 20000, example: "for i in range(1, len(nums)):\n    total += nums[i]" }
 *               errorOutput: { type: string, maxLength: 5000, example: "AssertionError: expected 6, got 5" }
 *               questionContext: { type: string, maxLength: 4000, example: "Return the sum of the list." }
 *               language: { type: string, enum: [python, javascript, java, cpp], example: python }
 *               sessionId: { type: string, pattern: "^[A-Za-z0-9_-]+$", maxLength: 64, example: "challenge-7" }
 *     responses:
 *       200:
 *         description: Hint
 *         headers:
 *           X-Latency-Ms: { schema: { type: integer } }
 *           X-Token-Count: { schema: { type: integer } }
 *           X-Hints-Remaining: { description: Hints left in this session, schema: { type: integer } }
 *         content:
 *           application/json:
 *             example: { success: true, data: { hint: "Check where your loop starts: is the first element included?", redacted: false, guidanceOnly: true, language: python, hintsUsed: 1, hintsRemaining: 4, ai_assisted: true, tokenCount: 18, latencyMs: 950 } }
 *       400:
 *         description: Invalid input, e.g. unsupported language
 *         content:
 *           application/json:
 *             example: { success: false, code: VALIDATION_ERROR, message: "language must be one of: python, javascript, java, cpp", field: language }
 *       401: { $ref: '#/components/responses/CopilotUnauthorized' }
 *       403: { $ref: '#/components/responses/CopilotForbidden' }
 *       429: { $ref: '#/components/responses/CopilotRateLimited' }
 *       503: { $ref: '#/components/responses/CopilotUnavailable' }
 */
router.post("/hint", ...gate, validate(hintSchema), rateLimit(() => limiters.hint, (req) => `user:${req.lmsUser.id}:hint:${hintSessionOf(req)}`), configGate('hint'), async (req, res) => {
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    const hintSession = hintSessionOf(req);
    const hintsRemaining = req.rateLimit.remaining;
    try {
        const result = await copilot.generateHint({ ...req.input, signal: controller.signal, modelOverride: req.copilotSettings?.model });
        const identity = await responseIdentity(req.lmsUser.id, 'hint', result.latencyMs, { promptTokens: result.promptTokens, completionTokens: result.completionTokens });
        aiAssistLog.record({
            feature: "playground_hint",
            userId: req.lmsUser.id,
            sessionId: hintSession,
            language: result.language,
            redacted: result.redacted,
            tokenCount: result.tokenCount,
            latencyMs: result.latencyMs,
        });
        res.setHeader("X-Latency-Ms", String(result.latencyMs));
        res.setHeader("X-Hints-Remaining", String(hintsRemaining));
        if (result.tokenCount !== null) res.setHeader("X-Token-Count", String(result.tokenCount));
        return res.json({
            success: true,
            data: { ...result, sessionId: hintSession, hintsUsed: limiters.hint.limit - hintsRemaining, hintsRemaining, ai_assisted: true, ...identity },
        });
    } catch (error) {
        return sendError(res, error);
    }
});

/**
 * @swagger
 * /api/copilot/generate:
 *   post:
 *     summary: Generate a structured content draft for instructors (MCQ, prompt or outline)
 *     tags: [Copilot]
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **RBAC:** `copilot:access` and role Instructor or Admin. **Rate limit:** 10 req/min per user.
 *
 *       Returns a structured JSON draft for review (`aiDrafted: true`). If the
 *       model does not return valid JSON, `structured` is false, `draft` is
 *       null and the text is in `raw`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [topic, contentType]
 *             properties:
 *               topic: { type: string, minLength: 3, maxLength: 300, example: "Introduction to REST APIs" }
 *               contentType: { type: string, enum: [mcq, prompt, outline], example: mcq }
 *               additionalContext: { type: string, maxLength: 4000, example: "Audience: first-year students. Focus on HTTP verbs." }
 *     responses:
 *       200:
 *         description: Structured draft with model, token usage and latency metadata
 *         content:
 *           application/json:
 *             examples:
 *               mcq:
 *                 value: { success: true, data: { contentType: mcq, structured: true, aiDrafted: true, draft: { title: "REST APIs: quick check", questions: [{ question: "Which HTTP verb creates a resource?", options: [GET, POST, DELETE, HEAD], answerIndex: 1, explanation: "POST creates a new resource." }] }, metadata: { model: gpt-4o-mini, tokenUsage: { promptTokens: 120, completionTokens: 410, totalTokens: 530 }, latencyMs: 5200 } } }
 *               outline:
 *                 value: { success: true, data: { contentType: outline, structured: true, aiDrafted: true, draft: { title: "REST APIs", sections: [{ heading: Introduction, points: ["What REST is"] }] }, metadata: { model: gpt-4o-mini, tokenUsage: { promptTokens: 110, completionTokens: 260, totalTokens: 370 }, latencyMs: 3100 } } }
 *       400:
 *         description: Invalid input. An unknown contentType lists the allowed types.
 *         content:
 *           application/json:
 *             example: { success: false, code: VALIDATION_ERROR, message: "contentType must be one of: mcq, prompt, outline", field: contentType, allowedTypes: [mcq, prompt, outline] }
 *       401: { $ref: '#/components/responses/CopilotUnauthorized' }
 *       403:
 *         description: Not an Instructor/Admin, or role lacks copilot:access
 *       429: { $ref: '#/components/responses/CopilotRateLimited' }
 *       503: { $ref: '#/components/responses/CopilotUnavailable' }
 */
router.post(
    "/generate",
    ...gate,
    authorizeRoles("Admin", "Instructor"),
    rateLimit(() => limiters.generate, byUser),
    validate(generateSchema, (issue) => (issue.path[0] === "contentType" ? { allowedTypes: copilot.DRAFT_TYPES } : {})),
    configGate('generate'),
    async (req, res) => {
        const controller = new AbortController();
        res.on("close", () => { if (!res.writableEnded) controller.abort(); });
        try {
            const result = await copilot.generateDraft({ ...req.input, signal: controller.signal, modelOverride: req.copilotSettings?.model });
            const identity = await responseIdentity(req.lmsUser.id, 'generate', result.metadata.latencyMs, result.metadata.tokenUsage);
            res.setHeader("X-Latency-Ms", String(result.metadata.latencyMs));
            if (result.metadata.tokenUsage.completionTokens !== null) res.setHeader("X-Token-Count", String(result.metadata.tokenUsage.completionTokens));
            return res.json({ success: true, data: { ...result, ...identity } });
        } catch (error) {
            return sendError(res, error);
        }
    }
);


/**
 * @swagger
 * /api/copilot/recommendations:
 *   get:
 *     summary: Three next lessons based on the signed-in learner's progress and results
 *     tags: [Copilot]
 *     security: [{bearerAuth: []}]
 *     responses:
 *       200:
 *         description: Exactly three lesson recommendations, or an empty list when insufficient data
 */
router.get("/recommendations", ...gate, async (req, res) => {
    try {
        const { recommendations } = require("../services/copilot/recommendationService");
        res.json({ success: true, data: await recommendations(req.lmsUser) });
    } catch (error) {
        sendError(res, error);
    }
});

/**
 * @swagger
 * /api/copilot/study-plan/{userId}:
 *   get:
 *     summary: Ordered study plan for the authenticated learner
 *     tags: [Copilot]
 *     security: [{bearerAuth: []}]
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: {type: integer, minimum: 1}
 *     responses:
 *       200:
 *         description: Up to five eligible lessons with position and rationale; empty when no lessons qualify
 *       401:
 *         description: Authentication required or account unavailable
 *       403:
 *         description: Missing Copilot permission or requested plan belongs to another account
 */
router.get("/study-plan/:userId", ...gate, async (req, res) => {
    if (String(req.lmsUser.id) !== req.params.userId) {
        return res.status(403).json({ success: false, code: "PERMISSION_DENIED", message: "Study plans are private." });
    }
    try {
        const { studyPlan } = require("../services/copilot/studyPlanService");
        res.json({ success: true, data: await studyPlan(req.lmsUser) });
    } catch (error) {
        sendError(res, error);
    }
});

const feedbackSchema = z.object({ responseId: z.string().uuid(), rating: z.union([z.literal(-1), z.literal(1)]) });
router.post("/feedback", ...gate, (req, res, next) => {
    if (typeof req.body?.rating !== 'number') return next('route');
    return validate(feedbackSchema)(req, res, next);
}, async (req, res) => {
    try {
        const db = require("../config/database");
        const { responseId, rating } = req.input;
        const updated = await db.copilotInteraction.updateMany({
            where: { id: responseId, userId: req.lmsUser.id },
            data: { feedbackRating: rating },
        });
        if (!updated.count) {
            return res.status(404).json({ success: false, code: "RESPONSE_NOT_FOUND", message: "Copilot response not found." });
        }
        res.json({ success: true, data: { responseId, rating } });
    } catch (error) {
        sendError(res, error);
    }
});

/**
 * @swagger
 * /api/copilot/context-quality/{lessonId}:
 *   get:
 *     summary: Inspect lesson context quality and remediation suggestions (Admin)
 *     tags: [Copilot]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: lessonId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: "Quality score, flags, transcript coverage and remediation suggestions" }
 *       400: { description: Invalid lesson ID }
 *       401: { description: Sign in required }
 *       403: { description: Admin role required }
 *       404: { description: Lesson not found }
 */
router.get("/context-quality/:lessonId", authenticateToken, authorizeRoles("ADMIN"), async (req, res) => {
    const lessonId = Number(req.params.lessonId);
    if (!Number.isSafeInteger(lessonId) || lessonId < 1) {
        return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Invalid lesson ID." });
    }
    try {
        const { getContext } = require("../services/copilot/contextService");
        const { quality } = await getContext({ lessonId, contextType: "lesson", user: req.lmsUser });
        res.json({ success: true, data: quality });
    } catch (error) {
        sendError(res, error);
    }
});

router.use(require('./copilotFeedbackRoutes'));

// Keep this namespace out of the unrelated /api module's account middleware.
// An unavailable endpoint is a routing problem, not a deleted learner account.
router.use((_req, res) => res.status(404).json({
    success: false,
    code: "COPILOT_ROUTE_NOT_FOUND",
    message: "This Copilot endpoint is not available on this server.",
}));


return router;
}
module.exports = createCopilotRouter();
module.exports.createCopilotRouter = createCopilotRouter;
