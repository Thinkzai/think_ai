const service = require("./liveService");
const jwt = require("jsonwebtoken");

/**
 * HTTP controllers for the Live Class Studio (self-contained Forum module).
 * Mirrors the response envelope used by the rest of the Forum module:
 *   { success: boolean, message?: string, data?: any }
 * The authenticated user is read from `req.user` (attached by the Forum auth
 * middleware) — never taken from the client.
 */

function isValidationError(error) {
    return error && (error.code === "VALIDATION" || error.code === "OPTION_NOT_FOUND");
}

function handleError(res, error, defaultMessage) {
    if (error && (error.code === "OPTION_NOT_FOUND" || error.code === "NOT_FOUND")) {
        return res.status(404).json({
            success: false,
            message: error.message || "Live session not found"
        });
    }
    if (error && error.code === "VALIDATION") {
        return res.status(400).json({ success: false, message: error.message });
    }
    if (error && error.code === "CONFLICT") {
        return res.status(409).json({ success: false, message: error.message });
    }
    if (error && error.code === "FORBIDDEN") {
        return res.status(403).json({ success: false, message: error.message });
    }
    console.error(defaultMessage, error);
    return res.status(500).json({ success: false, message: defaultMessage });
}

function getSession(req, res) {
    return service
        .getSession(req.params.id)
        .then((session) => {
            if (!session) return res.status(404).json({ success: false, message: "Live session not found" });
            return res.status(200).json({ success: true, data: session });
        })
        .catch((error) => handleError(res, error, "Failed to load session"));
}

function listSessions(req, res) {
    return service
        .listSessions()
        .then((sessions) => res.status(200).json({ success: true, data: sessions }))
        .catch((error) => handleError(res, error, "Failed to load live sessions"));
}

function createSession(req, res) {
    if (!req.user || !["INSTRUCTOR", "ADMIN", "SUPERADMIN", "LEARNER"].includes(String(req.user.role || "").toUpperCase())) {
        const error = new Error("Your account cannot create a live class");
        error.code = "FORBIDDEN";
        return handleError(res, error, "Failed to create live session");
    }
    const id = String(
        (req.body && req.body.id) ||
        `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    );
    return service
        .createSession(id, req.user, {
            title: req.body && req.body.title,
            scheduledAt: req.body && req.body.scheduledAt,
            status: "scheduled",
            durationMinutes: req.body && req.body.durationMinutes,
            participants: req.body && req.body.participants,
        })
        .then((session) => res.status(201).json({ success: true, data: session }))
        .catch((error) => handleError(res, error, "Failed to create live session"));
}

function joinSession(req, res) {
    return service
        .joinSession(req.params.id, req.user)
        .then((session) => {
            if (!session) return res.status(404).json({ success: false, message: "Live session not found" });
            return res.status(200).json({ success: true, data: session });
        })
        .catch((error) => handleError(res, error, "Failed to join session"));
}

function canManageSession(user) {
    return ["INSTRUCTOR", "ADMIN", "SUPERADMIN"].includes(String(user && user.role || "").toUpperCase());
}

async function updateSessionStatus(req, res) {
    try {
        const session = await service.getSession(req.params.id);
        if (!session) return res.status(404).json({ success: false, message: "Live session not found" });
        const isHost = req.user && String(session.hostId) === String(req.user.id);
        if (!canManageSession(req.user) && !isHost) {
            const error = new Error("Only the host, an Instructor, or an Admin can manage this class");
            error.code = "FORBIDDEN";
            return handleError(res, error, "Failed to update session status");
        }
        const updated = await service.updateSessionStatus(req.params.id, req.body && req.body.status, req.body && req.body.scheduledAt);
        const io = req.app && req.app.get("io");
        if (io) io.of("/studio").to(req.params.id).emit("session:state", updated);
        return res.status(200).json({ success: true, data: updated });
    } catch (error) {
        return handleError(res, error, "Failed to update session status");
    }
}

function createJitsiToken(req, res) {
    const secret = process.env.JITSI_JWT_SECRET;
    const appId = process.env.JITSI_APP_ID;
    const domain = process.env.JITSI_DOMAIN;
    const audience = process.env.JITSI_JWT_AUDIENCE?.trim() || 'jitsi';
    if (!secret || !appId || !domain) {
        return res.status(503).json({ success: false, message: "Jitsi is not configured for this environment" });
    }
    return service
        .getSession(req.params.id)
        .then((session) => {
            if (!session) {
                return res.status(404).json({ success: false, message: "Live session not found" });
            }
            const room = `thinkz-${String(req.params.id).replace(/[^a-z0-9_-]/gi, "-")}`;
            const userContext = { id: String(req.user.id), name: req.user.name || "Participant" };
            // Enable only when the Jitsi server enforces JWT moderator claims.
            if (process.env.JITSI_JWT_MODERATOR_CLAIMS === 'true') {
                userContext.moderator = session.hostId != null && req.user.id != null && String(session.hostId) === String(req.user.id);
            }
            const token = jwt.sign({
                aud: audience, iss: appId, sub: domain, room,
                context: { user: userContext },
            }, secret, { expiresIn: "10m" });
            return res.status(200).json({
                success: true,
                data: { room, token, domain, appId, expiresInSeconds: 600 }
            });
        })
        .catch((error) => handleError(res, error, "Failed to create video room token"));
}

function getMessages(req, res) {
    return service
        .getMessages(req.params.id)
        .then((data) => res.status(200).json({ success: true, data }))
        .catch((error) => handleError(res, error, "Failed to load messages"));
}

async function setChatDisabled(req, res) {
    try {
        const session = await service.setChatDisabled(req.params.id, req.user, req.body?.chatDisabled);
        const io = req.app && req.app.get('io');
        if (io) io.of('/studio').to(req.params.id).emit('session:state', session);
        return res.status(200).json({ success: true, data: session });
    } catch (error) {
        return handleError(res, error, 'Failed to update chat access');
    }
}

function sendMessage(req, res) {
    return service
        .sendMessage(req.params.id, req.user, req.body && req.body.text)
        .then((message) => {
            const io = req.app && req.app.get("io");
            if (io) io.of("/studio").to(req.params.id).emit("chat:new", message);
            return res.status(201).json({ success: true, data: message });
        })
        .catch((error) => handleError(res, error, "Failed to send message"));
}

function deleteMessage(req, res) {
    return service
        .deleteMessage(req.params.id, req.user, req.params.messageId)
        .then(() => res.status(200).json({ success: true, message: "Message deleted" }))
        .catch((error) => handleError(res, error, "Failed to delete message"));
}

function createPoll(req, res) {
    if (!canManageSession(req.user)) {
        const error = new Error("Only an Instructor or Admin can create a poll");
        error.code = "FORBIDDEN";
        return handleError(res, error, "Failed to create poll");
    }
    return service
        .createPoll(req.params.id, req.user, req.body || {})
        .then((poll) => res.status(201).json({ success: true, data: poll }))
        .catch((error) => handleError(res, error, "Failed to create poll"));
}

function votePoll(req, res) {
    return service
        .votePoll(req.params.pollId, req.user && req.user.id, req.body && req.body.optionId)
        .then((poll) => {
            if (!poll) return res.status(404).json({ success: false, message: "Poll not found" });
            return res.status(200).json({ success: true, data: poll });
        })
        .catch((error) => handleError(res, error, "Failed to vote on poll"));
}

function getBreakoutRooms(req, res) {
    return service
        .listBreakoutRooms(req.params.id)
        .then((data) => res.status(200).json({ success: true, data }))
        .catch((error) => handleError(res, error, "Failed to load breakout rooms"));
}

function createBreakoutRoom(req, res) {
    if (!canManageSession(req.user)) {
        const error = new Error("Only an Instructor or Admin can create a breakout room");
        error.code = "FORBIDDEN";
        return handleError(res, error, "Failed to create breakout room");
    }
    return service
        .createBreakoutRoom(req.params.id, req.body && req.body.name)
        .then((room) => res.status(201).json({ success: true, data: room }))
        .catch((error) => handleError(res, error, "Failed to create breakout room"));
}

function joinBreakoutRoom(req, res) {
    return service
        .joinBreakoutRoom(req.params.roomId, req.user)
        .then((room) => {
            if (!room) return res.status(404).json({ success: false, message: "Room not found" });
            return res.status(200).json({ success: true, data: room });
        })
        .catch((error) => handleError(res, error, "Failed to join breakout room"));
}

function leaveBreakoutRoom(req, res) {
    return service
        .leaveBreakoutRoom(req.params.roomId, req.user)
        .then(() => res.status(200).json({ success: true, message: "Left breakout room" }))
        .catch((error) => handleError(res, error, "Failed to leave breakout room"));
}

module.exports = {
    setChatDisabled,
    getSession,
    listSessions,
    createSession,
    joinSession,
    updateSessionStatus,
    createJitsiToken,
    getMessages,
    sendMessage,
    deleteMessage,
    createPoll,
    votePoll,
    getBreakoutRooms,
    createBreakoutRoom,
    joinBreakoutRoom,
    leaveBreakoutRoom
};
