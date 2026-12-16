/*
 * Socket.IO namespace "/copilot" (J-03): real-time copilot token delivery.
 * Full event schema: deliverables/copilot-websocket-events.md
 *
 * Connect:  io(`${API}/copilot`, { auth: { token: "<JWT>" } })
 *           Rejected with connect_error data { status: 401, code: "AUTH_REQUIRED" }
 *           or { status: 403, code: "PERMISSION_DENIED" }.
 *
 * Client -> server
 *   "copilot:ask"    { question, contextType, lessonId?, sessionId? }, ack?
 *                    ack({ ok: true, sessionId }) or ack({ ok: false, code, message })
 *   "copilot:resume" { sessionId, lastSeq }, ack?
 *                    replays the buffered tokens after lastSeq (last 50 kept),
 *                    then continues live
 *
 * Server -> client
 *   "copilot:stream" { sessionId, token, isComplete, latencyMs, seq }
 *                    latencyMs = ms since the question was received.
 *                    Final event has isComplete: true, token "" and
 *                    { tokenCount, latencyMs, firstTokenLatencyMs }
 *   "copilot:error"  { sessionId, code, message }
 *
 * RBAC and rate limits (free 20/min, premium 100/min) are shared with the HTTP API.
 */
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { z } = require("zod");

const prisma = require("../config/database");
const { TOKEN_ALGORITHM, getTokenSecret } = require("../config/authConfig");
const { hasPermission } = require("../services/permissionService");
const copilot = require("../services/copilot/copilotService");
const { CopilotError } = require("../services/copilot/llmClient");
const { chatLimiterFor } = require("../services/copilot/rateLimiter");
const sessionStore = require("../services/copilot/sessionStore");
const { createFeedbackService, tryRecordResponse } = require("../services/copilot/feedbackService");
const feedbackService = createFeedbackService(prisma);

const askSchema = z.object({
    question: z.string().trim().min(1, "question is required").max(2000),
    videoTimestamp: z.number().finite().nonnegative().optional(),
    contextType: z.enum(copilot.CONTEXT_TYPES, { message: `contextType must be one of: ${copilot.CONTEXT_TYPES.join(", ")}` }),
    lessonId: z.coerce.number().int().positive().optional(),
    videoTimestamp: z.number().finite().min(0).max(86400).optional(),
    sessionId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
});
const resumeSchema = z.object({
    sessionId: z.string().trim().min(1).max(64),
    lastSeq: z.coerce.number().int().min(0).default(0),
});

const room = (sessionId) => `copilot:${sessionId}`;

const STATUS = { AUTH_REQUIRED: 401, PERMISSION_DENIED: 403 };

function connectionError(code, message) {
    const error = new Error(message);
    error.data = { status: STATUS[code] || 400, code, message };
    return error;
}

/** Verifies the JWT and loads the user's current role from the database. */
async function authenticate(socket, next) {
    try {
        const secret = getTokenSecret();
        const raw = socket.handshake.auth?.token || socket.handshake.headers?.authorization || "";
        const token = String(raw).replace(/^Bearer\s+/i, "");
        if (!secret || !token) return next(connectionError("AUTH_REQUIRED", "Please sign in to continue."));

        let claims;
        try {
            claims = jwt.verify(token, secret, { algorithms: [TOKEN_ALGORITHM] });
        } catch {
            return next(connectionError("AUTH_REQUIRED", "Please sign in again."));
        }
        const id = Number(claims.id ?? claims.userId ?? claims.sub);
        const user = Number.isSafeInteger(id) && id > 0
            ? await prisma.user.findUnique({ where: { id }, select: { id: true, email: true, name: true, role: true } })
            : null;
        if (!user) return next(connectionError("AUTH_REQUIRED", "Account is unavailable."));
        if (!hasPermission(user.role, "copilot:access")) {
            return next(connectionError("PERMISSION_DENIED", 'Your role does not have the "copilot:access" permission.'));
        }
        socket.data.user = user;
        return next();
    } catch (error) {
        return next(connectionError("AUTH_REQUIRED", "Authentication failed."));
    }
}

function emitError(socket, sessionId, code, message, ack) {
    socket.emit("copilot:error", { sessionId: sessionId || null, code, message });
    if (typeof ack === "function") ack({ ok: false, code, message });
}

async function handleAsk(nsp, socket, payload, ack, policy) {
    const parsed = askSchema.safeParse(payload ?? {});
    if (!parsed.success) return emitError(socket, payload?.sessionId, "VALIDATION_ERROR", parsed.error.issues[0].message, ack);

    const user = socket.data.user;
    if (!hasPermission(user.role, "copilot:access")) {
        return emitError(socket, parsed.data.sessionId, "PERMISSION_DENIED", 'Your role does not have the "copilot:access" permission.', ack);
    }
    let settings;
    if (policy) {
        let decision;
        try { decision = await policy.check(user, 'chat'); }
        catch { return emitError(socket, parsed.data.sessionId, 'POLICY_UNAVAILABLE', 'Copilot is temporarily unavailable.', ack); }
        if (!decision.allowed) {
            if (decision.code === 'COPILOT_FEATURE_DISABLED') return emitError(socket, parsed.data.sessionId, decision.code, 'This Copilot feature is currently unavailable.', ack);
            if (decision.code === 'COPILOT_DAILY_BUDGET_EXCEEDED') return emitError(socket, parsed.data.sessionId, decision.code, 'Copilot has reached its daily usage limit.', ack);
            if (decision.code === 'RATE_LIMITED') return emitError(socket, parsed.data.sessionId, decision.code, `Too many copilot requests. Retry in ${Math.ceil(decision.retryAfterMs / 1000)}s.`, ack);
            return emitError(socket, parsed.data.sessionId, 'POLICY_UNAVAILABLE', 'Copilot is temporarily unavailable.', ack);
        }
        settings = decision.settings;
    } else {
        const limit = chatLimiterFor(user).hit(`user:${user.id}`);
        if (!limit.allowed) {
            return emitError(socket, parsed.data.sessionId, "RATE_LIMITED", `Too many copilot requests. Retry in ${Math.ceil(limit.retryAfterMs / 1000)}s.`, ack);
        }
    }

    const sessionId = parsed.data.sessionId || crypto.randomUUID();
    if (sessionStore.isActive(sessionId)) {
        return emitError(socket, sessionId, "SESSION_BUSY", "An answer is already streaming for this session.", ack);
    }

    const started = Date.now();
    sessionStore.start(sessionId, user.id);
    socket.join(room(sessionId));
    if (typeof ack === "function") ack({ ok: true, sessionId });

    // Every latency on this stream (tokens, first token, final total) is measured
    // from `started` on one clock, so latencyMs never goes backwards (J-03).
    let firstTokenLatencyMs = null;
    try {
        const result = await copilot.streamAnswer({
            user,
            input: { ...parsed.data, ...(parsed.data.contextType === 'lesson' && parsed.data.lessonId && parsed.data.videoTimestamp !== undefined ? { videoTimestampSeconds: Math.floor(parsed.data.videoTimestamp) } : {}) },
            ...(settings ? { modelOverride: settings.model } : {}),
            onToken: (token) => {
                // The session can be evicted mid-stream (expiry / size cap);
                // keep streaming live, replay is just no longer possible.
                const latencyMs = Date.now() - started;
                if (firstTokenLatencyMs === null) firstTokenLatencyMs = latencyMs;
                const chunk = sessionStore.append(sessionId, token, latencyMs);
                nsp.to(room(sessionId)).emit("copilot:stream", { sessionId, token, isComplete: false, latencyMs, seq: chunk ? chunk.seq : null });
            },
        });
        const responseId = process.env.COPILOT_FEEDBACK_ENABLED === 'true' ? await tryRecordResponse(feedbackService, user.id, 'chat', result.latencyMs, { promptTokens: result.promptTokens, completionTokens: result.completionTokens }) : null;
        const identity = responseId ? { responseId } : {};
        const summary = {
            ...(result.responseId ? { interactionId: result.responseId } : {}),
            tokenCount: result.tokenCount,
            latencyMs: Math.max(result.latencyMs, Date.now() - started),
            firstTokenLatencyMs: result.firstTokenLatencyMs ?? firstTokenLatencyMs,
            ...identity,
        };
        const final = sessionStore.finish(sessionId, summary);
        nsp.to(room(sessionId)).emit("copilot:stream", { sessionId, token: "", isComplete: true, seq: final ? final.seq : null, ...summary });
    } catch (error) {
        sessionStore.finish(sessionId, null);
        const safe = error instanceof CopilotError ? error : new CopilotError(500, "COPILOT_INTERNAL_ERROR", "Copilot request failed.");
        if (!(error instanceof CopilotError)) console.error("[copilot:socket] unexpected error:", error);
        nsp.to(room(sessionId)).emit("copilot:error", { sessionId, code: safe.code, message: safe.message });
    }
}

function handleResume(socket, payload, ack) {
    const parsed = resumeSchema.safeParse(payload ?? {});
    if (!parsed.success) return emitError(socket, payload?.sessionId, "VALIDATION_ERROR", parsed.error.issues[0].message, ack);

    const { sessionId, lastSeq } = parsed.data;
    const backlog = sessionStore.since(sessionId, socket.data.user.id, lastSeq);
    if (!backlog) return emitError(socket, sessionId, "SESSION_NOT_FOUND", "This copilot session has expired or does not exist.", ack);

    // Join first, then replay synchronously: no live token can slip between.
    socket.join(room(sessionId));
    for (const chunk of backlog.chunks) {
        socket.emit("copilot:stream", { sessionId, token: chunk.token, isComplete: false, latencyMs: chunk.latencyMs, seq: chunk.seq, replayed: true });
    }
    if (backlog.complete && backlog.summary) {
        socket.emit("copilot:stream", { sessionId, token: "", isComplete: true, seq: backlog.total + 1, ...backlog.summary });
    }
    if (typeof ack === "function") ack({ ok: true, sessionId, replayed: backlog.chunks.length, dropped: backlog.dropped, complete: backlog.complete });
}

function initCopilotSocket(io, { policy } = {}) {
    const nsp = io.of("/copilot");
    nsp.use(authenticate);
    nsp.on("connection", (socket) => {
        socket.on("copilot:ask", (payload, ack) => { void handleAsk(nsp, socket, payload, ack, policy); });
        socket.on("copilot:resume", (payload, ack) => handleResume(socket, payload, ack));
    });
    return nsp;
}

module.exports = initCopilotSocket;
