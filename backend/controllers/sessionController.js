// J8: live session API (/api/v1/sessions and /api/sessions), backed by the
// LiveSession / LiveAttendee tables through services/sessionApiService.
const { z } = require("zod");
const service = require("../services/sessionApiService");
const { broadcastSessionStarted, broadcastSessionEnded } = require("../services/liveSessionNotificationService");

const isoDate = z
    .string()
    .trim()
    .refine((v) => /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)), "Use an ISO date-time, e.g. 2026-12-24T10:00:00Z");

const createSchema = z.object({
    title: z.string().trim().min(3, "title must be at least 3 characters long").max(200),
    description: z.string().trim().max(2000).optional(),
    // `startTime` is the older field name; `scheduledAt` is preferred.
    scheduledAt: isoDate.optional(),
    startTime: isoDate.optional(),
    durationMinutes: z.coerce.number().int().min(5).max(600).optional(),
    hostId: z.union([z.string().trim().min(1), z.number().int().positive()]).optional(),
    instructorId: z.union([z.string().trim().min(1), z.number().int().positive()]).optional(),
    // J18: the batch this class is for; its learners' attendance is tracked.
    batchId: z.coerce.number().int().positive().optional(),
});

const updateSchema = z
    .object({
        title: z.string().trim().min(3).max(200).optional(),
        description: z.string().trim().max(2000).nullable().optional(),
        scheduledAt: isoDate.nullable().optional(),
        durationMinutes: z.coerce.number().int().min(5).max(600).nullable().optional(),
        batchId: z.coerce.number().int().positive().nullable().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, "Send at least one field to update.");

const listSchema = z.object({
    status: z.enum(["scheduled", "live", "ended"]).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const attendanceSchema = z.object({
    userId: z.coerce.number().int().positive().optional(),
    userName: z.string().trim().min(1).max(120).optional(),
});

const recordingSchema = z.object({
    sessionId: z.union([z.string().trim().min(1), z.number().int().positive()]).transform(String),
    recordingUrl: z.string().trim().url("recordingUrl must be a valid URL").refine((v) => /^https:\/\//i.test(v), "recordingUrl must use https"),
});

const idSchema = z.string().trim().min(1, "Session id is required.").max(100);

function validationError(res, error) {
    const issue = error.issues[0];
    const field = issue.path.join(".") || undefined;
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(field ? { field } : {}) });
}

/** Runs a handler and maps SessionError / unexpected errors to the standard shape. */
function handle(label, fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof service.SessionError) {
                return res.status(error.status).json({
                    success: false,
                    code: error.code,
                    message: error.message,
                    ...(error.field ? { field: error.field } : {}),
                });
            }
            console.error(`[sessions] ${label} failed:`, error.message);
            return res.status(500).json({ success: false, code: "SESSION_ERROR", message: `Could not ${label}.` });
        }
    };
}

function parseId(req, res) {
    const parsed = idSchema.safeParse(String(req.params.id ?? ""));
    if (!parsed.success) {
        validationError(res, parsed.error);
        return null;
    }
    return parsed.data;
}

function emit(req, event, payload) {
    const io = req.app.get("io");
    if (io && typeof io.emit === "function") io.emit(event, payload);
}

// POST /sessions
const createSession = handle("create the session", async (req, res) => {
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed.error);
    const body = parsed.data;
    const session = await service.createSession(req.user, {
        title: body.title,
        description: body.description,
        scheduledAt: body.scheduledAt ?? body.startTime,
        durationMinutes: body.durationMinutes,
        hostId: body.hostId ?? body.instructorId,
        batchId: body.batchId,
    });
    emit(req, "session_created", session);
    return res.status(201).json({ success: true, message: "Session created.", data: session });
});

// GET /sessions
const getSessions = handle("load sessions", async (req, res) => {
    const parsed = listSchema.safeParse(req.query ?? {});
    if (!parsed.success) return validationError(res, parsed.error);
    const result = await service.listSessions(parsed.data);
    return res.status(200).json({ success: true, data: result.items, pagination: { page: result.page, limit: result.limit, total: result.total, totalPages: result.totalPages } });
});

// GET /sessions/:id
const getSessionById = handle("load the session", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    return res.status(200).json({ success: true, data: await service.getSession(id) });
});

// PUT /sessions/:id  (admin)
const updateSession = handle("update the session", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    const parsed = updateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed.error);
    return res.status(200).json({ success: true, message: "Session updated.", data: await service.updateSession(id, parsed.data) });
});

// DELETE /sessions/:id  (admin)
const deleteSession = handle("delete the session", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    await service.deleteSession(id);
    return res.status(200).json({ success: true, message: "Session deleted." });
});

// PATCH|POST /sessions/:id/start
const startSession = handle("start the session", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    const { session, changed } = await service.startSession(id, req.user);
    if (changed) {
        emit(req, "session_started", session);
        const io = req.app.get("io");
        if (io?.sockets?.sockets) broadcastSessionStarted(io, { ...session, roomName: session.room });
    }
    return res.status(200).json({ success: true, message: changed ? "Session started." : "Session is already live.", data: session });
});

// PATCH /sessions/:id/end
const endSession = handle("end the session", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    const { session, changed } = await service.endSession(id, req.user);
    if (changed) {
        emit(req, "session_ended", session);
        const io = req.app.get("io");
        if (io?.sockets?.sockets) broadcastSessionEnded(io, { ...session, roomName: session.room });
    }
    return res.status(200).json({ success: true, message: changed ? "Session ended." : "Session had already ended.", data: session });
});

// POST /sessions/:id/attendance
const markAttendance = handle("mark attendance", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    const parsed = attendanceSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed.error);
    const data = await service.markAttendance(id, req.user, parsed.data);
    return res.status(201).json({ success: true, message: "Attendance marked.", data });
});

// GET /sessions/:id/recording
const getRecording = handle("load the recording", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    return res.status(200).json({ success: true, data: await service.getRecording(id) });
});

// POST|GET /sessions/:id/join-token
const getJoinToken = handle("create the join token", async (req, res) => {
    const id = parseId(req, res);
    if (!id) return;
    return res.status(200).json({ success: true, data: await service.createJoinToken(id, req.user) });
});

// POST /sessions/callback/recording  (Jibri, service credential only)
const saveRecordingCallback = handle("save the recording", async (req, res) => {
    const parsed = recordingSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed.error);
    const data = await service.saveRecording(parsed.data);
    emit(req, "recording_ready", data);
    return res.status(200).json({ success: true, message: "Recording saved.", data });
});

// POST /sessions/broadcast { sessionId, event }  (admin)
const broadcastSessionEvent = handle("broadcast the session event", async (req, res) => {
    const { sessionId, event } = req.body || {};
    if ((typeof sessionId !== "string" && !Number.isSafeInteger(sessionId)) ||
        !String(sessionId).trim() || !["session:started", "session:ended"].includes(event)) {
        return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Provide a sessionId and a session:started or session:ended event." });
    }
    const session = await service.getSession(String(sessionId));
    const io = req.app.get("io");
    if (!io?.sockets?.sockets) {
        return res.status(503).json({ success: false, code: "LIVE_BROADCAST_UNAVAILABLE", message: "The live notification server is unavailable." });
    }
    const notify = event === "session:started" ? broadcastSessionStarted : broadcastSessionEnded;
    const recipients = notify(io, { ...session, roomName: session.room });
    return res.status(200).json({ success: true, notifiedUsers: new Set(recipients).size });
});

module.exports = {
    createSession,
    getSessions,
    getSessionById,
    updateSession,
    deleteSession,
    startSession,
    endSession,
    markAttendance,
    getRecording,
    getJoinToken,
    saveRecordingCallback,
    broadcastSessionEvent,
};
