const repository = require("./liveRepository");

/**
 * Business logic for the Live Class Studio (self-contained Forum module).
 * Serializes Prisma records into the exact shape the existing Live Class UI
 * consumes. All user identity is derived from the authenticated `user`
 * (attached by the Forum auth middleware) — never trusted from the request.
 */

function serializePoll(poll) {
    if (!poll) return null;
    const options = (poll.options || [])
        .map((option) => ({ id: option.id, text: option.text, votes: option.votes }))
        .filter((option) => option.text.trim().length > 0);
    const totalVotes = options.reduce((sum, option) => sum + option.votes, 0);
    return {
        id: poll.id,
        question: poll.question,
        status: poll.status,
        totalVotes,
        createdAt: poll.createdAt ? poll.createdAt.toISOString() : new Date().toISOString(),
        options: options.map((option) => ({
            ...option,
            percent: totalVotes === 0 ? 0 : Math.round((option.votes / totalVotes) * 100)
        }))
    };
}

function serializeMessage(message) {
    return {
        id: message.id,
        userId: message.userId,
        userName: message.userName,
        text: message.text,
        timestamp: message.createdAt ? message.createdAt.toISOString() : new Date().toISOString(),
        deleted: Boolean(message.deleted)
    };
}

function serializeSession(session) {
    if (!session) return null;
    return {
        id: session.id,
        title: session.title,
        hostId: session.hostId,
        status: session.status,
        chatDisabled: Boolean(session.chatDisabled),
        scheduledAt: session.scheduledAt ? session.scheduledAt.toISOString() : null,
        durationMinutes: session.durationMinutes ?? null,
        participantCount: Array.isArray(session.participants) ? session.participants.length : 0,
        startedAt: session.startedAt ? session.startedAt.toISOString() : null,
        attendees: (session.attendees || []).map((attendee) => {
            const joinedAt = attendee.createdAt ? attendee.createdAt.toISOString() : null;
            const lastSeenAt = attendee.updatedAt ? attendee.updatedAt.toISOString() : joinedAt;
            const durationSeconds = joinedAt && lastSeenAt
                ? Math.max(0, Math.round((new Date(lastSeenAt).getTime() - new Date(joinedAt).getTime()) / 1000))
                : null;
            return {
                userId: attendee.userId,
                name: attendee.userName,
                online: Boolean(attendee.online),
                muted: Boolean(attendee.muted),
                cameraOn: Boolean(attendee.cameraOn),
                raisedHand: Boolean(attendee.raisedHand),
                joinedAt,
                lastSeenAt,
                durationSeconds
            };
        }),
        polls: (session.polls || []).map(serializePoll),
        messages: (session.messages || []).map(serializeMessage)
    };
}

function serializeBreakoutRooms(rooms) {
    return (rooms || []).map((room) => ({
        id: room.id,
        name: room.name,
        status: room.status,
        members: (room.members || []).map((member) => ({
            userId: member.userId,
            userName: member.userName
        }))
    }));
}

function assertStringId(value, message) {
    if (typeof value !== "string" || !value.trim()) {
        const error = new Error(message || "A valid id is required");
        error.code = "VALIDATION";
        throw error;
    }
    return value.trim();
}

function notFound(message) {
    const error = new Error(message || "Live session not found");
    error.code = "NOT_FOUND";
    return error;
}

function getSession(sessionId) {
    const id = assertStringId(sessionId, "Session id is required");
    return repository.getSession(id).then(serializeSession);
}

function getSessionRecord(sessionId) {
    const id = assertStringId(sessionId, "Session id is required");
    return repository.getSession(id);
}

async function requireSession(sessionId) {
    const id = assertStringId(sessionId, "Session id is required");
    const session = await repository.getSession(id);
    if (!session) throw notFound("Live session not found");
    return session;
}

function listSessions() {
    return repository.listSessions().then((sessions) => sessions.map(serializeSession));
}

/**
 * Explicitly creates a live session. Reads and joins never create rows, so an
 * unknown/deep-linked id can no longer materialize a synthetic demo session.
 */
async function createSession(sessionId, user, { title, scheduledAt, status, durationMinutes, participants } = {}) {
    const id = assertStringId(sessionId, "Session id is required");
    const cleanTitle = String(title || "").trim();
    if (!cleanTitle) {
        const error = new Error("Session title is required");
        error.code = "VALIDATION";
        throw error;
    }
    let parsedSchedule;
    if (scheduledAt !== undefined && scheduledAt !== null && scheduledAt !== "") {
        if (!/^\d{4}-\d{2}-\d{2}T/.test(String(scheduledAt))) {
            const error = new Error("Use a four-digit year in the session date and time");
            error.code = "VALIDATION";
            throw error;
        }
        parsedSchedule = new Date(scheduledAt);
        if (Number.isNaN(parsedSchedule.getTime())) {
            const error = new Error("Choose a valid session date and time");
            error.code = "VALIDATION";
            throw error;
        }
    }
    if (durationMinutes != null && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)) {
        const error = new Error("Duration must be between 1 and 1440 minutes"); error.code = "VALIDATION"; throw error;
    }
    if (participants != null && (!Array.isArray(participants) || participants.length > 100 || participants.some((entry) => typeof entry !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.trim())))) {
        const error = new Error("Enter up to 100 valid participant email addresses"); error.code = "VALIDATION"; throw error;
    }
    const cleanParticipants = [...new Set((participants || []).map((entry) => entry.trim().toLowerCase()))];
    const nextStatus = ["scheduled", "live", "ended"].includes(String(status || "").toLowerCase())
        ? String(status).toLowerCase()
        : "scheduled";
    const existing = await repository.getSession(id);
    if (existing) {
        const error = new Error("A live session with this id already exists");
        error.code = "CONFLICT";
        throw error;
    }
    const created = await repository.createSession({
        id,
        title: cleanTitle,
        hostId: String((user && user.id) || "system"),
        status: nextStatus,
        scheduledAt: parsedSchedule,
        durationMinutes: durationMinutes ?? null,
        participants: cleanParticipants,
    });
    return serializeSession(await repository.getSession(created.id));
}

/**
 * Explicit development/test seed helper. Never called by production reads.
 * Keeps the historical "s1" fixture available when a caller opts in.
 */
async function ensureSession(sessionId) {
    const id = assertStringId(sessionId, "Session id is required");
    const existing = await repository.getSession(id);
    if (!existing) {
        await repository.createSession({
            id,
            title: "React Hooks Deep Dive — Live Class",
            hostId: "u1",
            status: "live"
        });
    }
    return serializeSession(await repository.getSession(id));
}

async function joinSession(sessionId, user) {
    const id = assertStringId(sessionId, "Session id is required");
    await requireSession(id);
    const userId = String((user && user.id) || "guest");
    const userName = (user && user.name) || "Guest";
    await repository.upsertAttendee(id, { userId, userName, online: true });
    return serializeSession(await repository.getSession(id));
}

async function updateSessionStatus(sessionId, status, scheduledAt) {
    const id = assertStringId(sessionId, "Session id is required");
    const nextStatus = String(status || "").trim().toLowerCase();
    if (!["scheduled", "live", "ended"].includes(nextStatus)) {
        const error = new Error("Session status must be scheduled, live, or ended");
        error.code = "VALIDATION";
        throw error;
    }

    let parsedSchedule;
    if (scheduledAt !== undefined && scheduledAt !== null && scheduledAt !== "") {
        if (!/^\d{4}-\d{2}-\d{2}T/.test(String(scheduledAt))) {
            const error = new Error("Use a four-digit year in the session date and time");
            error.code = "VALIDATION";
            throw error;
        }
        parsedSchedule = new Date(scheduledAt);
        if (Number.isNaN(parsedSchedule.getTime())) {
            const error = new Error("Choose a valid session date and time");
            error.code = "VALIDATION";
            throw error;
        }
    } else if (nextStatus === "scheduled") {
        const error = new Error("Choose a session date and time before scheduling");
        error.code = "VALIDATION";
        throw error;
    }

    await requireSession(id);
    await repository.updateSessionStatus(id, nextStatus, parsedSchedule);
    return serializeSession(await repository.getSession(id));
}

function getMessages(sessionId) {
    const id = assertStringId(sessionId, "Session id is required");
    return requireSession(id)
        .then(() => repository.listMessages(id))
        .then((messages) => messages.map(serializeMessage));
}

function updateSessionPresence(sessionId, userId, patch) {
    const id = assertStringId(sessionId, "Session id is required");
    const cleanUserId = String(userId || "");
    const safePatch = {};
    ["online", "muted", "cameraOn", "raisedHand"].forEach((key) => {
        if (patch && typeof patch[key] === "boolean") safePatch[key] = patch[key];
    });
    if (!cleanUserId) throw new Error("userId is required");
    if (Object.keys(safePatch).length === 0) return Promise.resolve(null);
    return repository.updateAttendeePresence(id, cleanUserId, safePatch);
}

function sendMessage(sessionId, user, text) {
    const id = assertStringId(sessionId, "Session id is required");
    const cleanText = String(text || "").trim().slice(0, 1000);
    if (!cleanText) {
        const error = new Error("Message text is required");
        error.code = "VALIDATION";
        throw error;
    }
    const userId = String((user && user.id) || "guest");
    const userName = (user && user.name) || "Guest";
    return requireSession(id)
        .then((session) => {
            if (session.chatDisabled) {
                const error = new Error("Live Studio chat is disabled for this session");
                error.code = "FORBIDDEN";
                throw error;
            }
            return repository.createMessage(id, { userId, userName, text: cleanText });
        })
        .then(serializeMessage);
}

async function setChatDisabled(sessionId, user, chatDisabled) {
    const session = await requireSession(sessionId);
    const role = String(user?.role || '').toUpperCase();
    if (String(user?.id || '') !== String(session.hostId) && !['ADMIN', 'SUPERADMIN'].includes(role)) {
        const error = new Error('Only the host or an admin can change chat access');
        error.code = 'FORBIDDEN';
        throw error;
    }
    if (typeof chatDisabled !== 'boolean') {
        const error = new Error('chatDisabled must be a boolean');
        error.code = 'VALIDATION';
        throw error;
    }
    return serializeSession(await repository.updateChatDisabled(session.id, chatDisabled));
}

function deleteMessage(sessionId, user, messageId) {
    const id = assertStringId(sessionId, "Session id is required");
    const message = Number(messageId);
    if (!Number.isInteger(message) || message <= 0) {
        const error = new Error("Message id must be a positive integer");
        error.code = "VALIDATION";
        throw error;
    }
    return repository.getMessage(id, message).then((existing) => {
        if (!existing) {
            const error = new Error("Message not found");
            error.code = "NOT_FOUND";
            throw error;
        }
        const role = String((user && user.role) || "").toUpperCase();
        const canModerate = role === "INSTRUCTOR" || role === "ADMIN";
        if (!canModerate && String(existing.userId) !== String(user && user.id)) {
            const error = new Error("You can only delete your own messages");
            error.code = "FORBIDDEN";
            throw error;
        }
        return repository.softDeleteMessage(id, message);
    });
}

function createPoll(sessionId, user, { question, options }) {
    const id = assertStringId(sessionId, "Session id is required");
    const cleanQuestion = String(question || "").trim();
    const cleanOptions = Array.isArray(options)
        ? options.map((text) => String(text).trim()).filter(Boolean).slice(0, 6)
        : [];
    if (cleanQuestion.length < 5) {
        const error = new Error("Question must be at least 5 characters");
        error.code = "VALIDATION";
        throw error;
    }
    if (cleanOptions.length < 2) {
        const error = new Error("At least 2 options are required");
        error.code = "VALIDATION";
        throw error;
    }
    return requireSession(id)
        .then(() => repository.createPoll(id, { question: cleanQuestion, options: cleanOptions }))
        .then(serializePoll);
}

function votePoll(pollId, userId, optionId) {
    const poll = Number(pollId);
    const option = Number(optionId);
    if (!Number.isInteger(poll) || poll <= 0) {
        const error = new Error("Poll id must be a positive integer");
        error.code = "VALIDATION";
        throw error;
    }
    if (!Number.isInteger(option) || option <= 0) {
        const error = new Error("Option id must be a positive integer");
        error.code = "VALIDATION";
        throw error;
    }
    return repository.castVote(poll, String(userId), option).then(serializePoll);
}

function listBreakoutRooms(sessionId) {
    const id = assertStringId(sessionId, "Session id is required");
    return requireSession(id)
        .then(() => repository.listBreakoutRooms(id))
        .then(serializeBreakoutRooms);
}

async function createBreakoutRoom(sessionId, name) {
    const id = assertStringId(sessionId, "Session id is required");
    const cleanName = String(name || "").trim();
    if (!cleanName) {
        const error = new Error("Room name is required");
        error.code = "VALIDATION";
        throw error;
    }
    await requireSession(id);
    const room = await repository.createBreakoutRoom(id, cleanName);
    return serializeBreakoutRooms([room])[0];
}

function joinBreakoutRoom(roomId, user) {
    const room = Number(roomId);
    if (!Number.isInteger(room) || room <= 0) {
        const error = new Error("Room id must be a positive integer");
        error.code = "VALIDATION";
        throw error;
    }
    const userId = String((user && user.id) || "guest");
    const userName = (user && user.name) || "Guest";
    return repository.joinBreakoutRoom(room, { userId, userName }).then(() =>
        repository.getBreakoutRoom(room)
    );
}

function leaveBreakoutRoom(roomId, user) {
    const room = Number(roomId);
    if (!Number.isInteger(room) || room <= 0) {
        const error = new Error("Room id must be a positive integer");
        error.code = "VALIDATION";
        throw error;
    }
    const userId = String((user && user.id) || "guest");
    return repository.leaveBreakoutRoom(room, userId).then(() =>
        repository.getBreakoutRoom(room)
    );
}

module.exports = {
    setChatDisabled,
    serializeSession,
    serializePoll,
    getSession,
    getSessionRecord,
    listSessions,
    createSession,
    ensureSession,
    joinSession,
    updateSessionStatus,
    updateSessionPresence,
    getMessages,
    sendMessage,
    deleteMessage,
    createPoll,
    votePoll,
    listBreakoutRooms,
    createBreakoutRoom,
    joinBreakoutRoom,
    leaveBreakoutRoom
};
