// J8: live session API on the same LiveSession / LiveAttendee tables as Live
// Studio, so /api/v1/sessions and /api/studio always agree. Replaces the old
// in-memory mock (sessions were lost on every restart).
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const prisma = require("../config/database");

/** J18: attendance follows the live class. Never blocks or breaks the class itself. */
async function attendanceHook(name, sessionId) {
    try {
        return await require("./attendanceService")[name](sessionId);
    } catch (error) {
        console.error(`[attendance] ${name} failed:`, error.message);
        return null;
    }
}

const STATUS = Object.freeze({ SCHEDULED: "scheduled", LIVE: "live", ENDED: "ended" });
const STAFF_ROLES = new Set(["admin", "superadmin", "instructor", "ta"]);
const JOIN_TOKEN_TTL_SECONDS = Number(process.env.JITSI_TOKEN_TTL_SECONDS) || 2 * 60 * 60;

class SessionError extends Error {
    constructor(status, code, message, field) {
        super(message);
        this.status = status;
        this.code = code;
        if (field) this.field = field;
    }
}

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isAdmin = (user) => ["admin", "superadmin"].includes(roleOf(user));
const isHost = (session, user) => user && String(session.hostId) === String(user.id);

/** Same room name Live Studio uses, so both APIs open the same Jitsi room. */
const roomName = (sessionId) => `thinkz-${String(sessionId).replace(/[^a-z0-9_-]/gi, "-")}`;

/** Public shape of a session. */
function serialize(session) {
    const attendees = session.attendees || [];
    return {
        id: session.id,
        title: session.title,
        description: session.description ?? null,
        hostId: session.hostId,
        status: session.status,
        scheduledAt: session.scheduledAt ?? null,
        durationMinutes: session.durationMinutes ?? null,
        batchId: session.batchId ?? null,
        startedAt: session.status === STATUS.SCHEDULED ? null : session.startedAt ?? null,
        endedAt: session.endedAt ?? null,
        room: roomName(session.id),
        hasRecording: Boolean(session.recordingUrl),
        attendeeCount: session._count?.attendees ?? attendees.length,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
    };
}

async function requireSession(id) {
    const session = await prisma.liveSession.findUnique({
        where: { id: String(id) },
        include: { _count: { select: { attendees: true } } },
    });
    if (!session) throw new SessionError(404, "SESSION_NOT_FOUND", "Live session not found.");
    return session;
}

/** Admin can manage any session; an instructor only the sessions they host. */
function assertCanManage(session, user) {
    if (isAdmin(user)) return;
    if (roleOf(user) === "instructor" && isHost(session, user)) return;
    throw new SessionError(403, "FORBIDDEN", "Only an admin or this session's instructor can do this.");
}

/**
 * Creates a scheduled session hosted by the caller (or by hostId when an
 * admin creates it for an instructor).
 */
async function requireBatch(batchId) {
    if (batchId === undefined || batchId === null) return null;
    const batch = await prisma.batch.findUnique({ where: { id: Number(batchId) }, select: { id: true } });
    if (!batch) throw new SessionError(404, "BATCH_NOT_FOUND", "Batch not found.", "batchId");
    return batch.id;
}

async function createSession(user, { title, description, scheduledAt, durationMinutes, hostId, batchId }) {
    const host = hostId !== undefined && hostId !== null && isAdmin(user) ? String(hostId) : String(user?.id ?? hostId ?? "system");
    const linkedBatch = await requireBatch(batchId);
    const session = await prisma.liveSession.create({
        data: {
            id: crypto.randomUUID(),
            ...(linkedBatch ? { batchId: linkedBatch } : {}),
            title,
            description: description || null,
            hostId: host,
            status: STATUS.SCHEDULED,
            scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
            durationMinutes: durationMinutes ?? null,
        },
    });
    return serialize({ ...session, _count: { attendees: 0 } });
}

/** Paginated list, soonest first. */
async function listSessions({ status, page = 1, limit = 20 } = {}) {
    const where = status ? { status } : {};
    const [rows, total] = await Promise.all([
        prisma.liveSession.findMany({
            where,
            orderBy: [{ scheduledAt: "asc" }, { createdAt: "desc" }],
            skip: (page - 1) * limit,
            take: limit,
            include: { _count: { select: { attendees: true } } },
        }),
        prisma.liveSession.count({ where }),
    ]);
    return { items: rows.map(serialize), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

async function getSession(id) {
    return serialize(await requireSession(id));
}

/** Admin-only edit of title, description, schedule or duration. */
async function updateSession(id, changes) {
    const session = await requireSession(id);
    if (session.status === STATUS.ENDED) throw new SessionError(409, "SESSION_ENDED", "This session has already ended.");
    const data = {};
    for (const key of ["title", "description", "durationMinutes"]) if (changes[key] !== undefined) data[key] = changes[key];
    if (changes.batchId !== undefined) {
        data.batchId = await requireBatch(changes.batchId);
        if (session.batchId && data.batchId !== session.batchId
            && await prisma.attendanceRecord.count({ where: { sessionId: session.id } })) {
            throw new SessionError(409, "ATTENDANCE_EXISTS", "This class already has attendance for another batch.", "batchId");
        }
    }
    if (changes.scheduledAt !== undefined) data.scheduledAt = changes.scheduledAt ? new Date(changes.scheduledAt) : null;
    const updated = await prisma.liveSession.update({
        where: { id: session.id },
        data,
        include: { _count: { select: { attendees: true } } },
    });
    return serialize(updated);
}

async function deleteSession(id) {
    const session = await requireSession(id);
    if (session.status === STATUS.LIVE) throw new SessionError(409, "SESSION_LIVE", "End the session before deleting it.");
    await prisma.liveSession.delete({ where: { id: session.id } });
    return { id: session.id };
}

/** scheduled -> live. Starting an already-live session is a no-op. */
async function startSession(id, user) {
    const session = await requireSession(id);
    assertCanManage(session, user);
    if (session.status === STATUS.ENDED) throw new SessionError(409, "SESSION_ENDED", "This session has already ended.");
    if (session.status === STATUS.LIVE) return { session: serialize(session), changed: false };
    const updated = await prisma.liveSession.update({
        where: { id: session.id },
        data: { status: STATUS.LIVE, startedAt: new Date() },
        include: { _count: { select: { attendees: true } } },
    });
    await attendanceHook("onSessionStarted", session.id);
    return { session: serialize(updated), changed: true };
}

/** scheduled|live -> ended; everyone is marked offline. */
async function endSession(id, user) {
    const session = await requireSession(id);
    assertCanManage(session, user);
    if (session.status === STATUS.ENDED) return { session: serialize(session), changed: false };
    const endedAt = new Date();
    const wasLive = session.status === STATUS.LIVE;
    const updated = await prisma.liveSession.update({
        where: { id: session.id },
        data: {
            status: STATUS.ENDED,
            endedAt,
            ...(wasLive && !session.durationMinutes
                ? { durationMinutes: Math.max(1, Math.round((endedAt - new Date(session.startedAt)) / 60000)) }
                : {}),
        },
        include: { _count: { select: { attendees: true } } },
    });
    await prisma.liveAttendee.updateMany({ where: { sessionId: session.id, online: true }, data: { online: false } });
    await attendanceHook("onSessionEnded", session.id);
    return { session: serialize(updated), changed: true };
}

/**
 * Marks attendance while the session is live. A learner marks themself;
 * staff (admin, instructor, TA) may mark another user by userId.
 */
async function markAttendance(id, user, { userId, userName } = {}) {
    const session = await requireSession(id);
    if (session.status !== STATUS.LIVE) {
        throw new SessionError(409, "SESSION_NOT_LIVE", "Attendance can only be marked while the session is live.");
    }

    let target = { id: user.id, name: user.name || user.email || "Participant" };
    if (userId !== undefined && String(userId) !== String(user.id)) {
        if (!STAFF_ROLES.has(roleOf(user))) {
            throw new SessionError(403, "FORBIDDEN", "Only staff can mark attendance for someone else.");
        }
        const other = await prisma.user.findUnique({ where: { id: Number(userId) }, select: { id: true, name: true, email: true } });
        if (!other) throw new SessionError(404, "USER_NOT_FOUND", "That user does not exist.", "userId");
        target = { id: other.id, name: userName || other.name || other.email };
    }

    const attendee = await prisma.liveAttendee.upsert({
        where: { sessionId_userId: { sessionId: session.id, userId: String(target.id) } },
        update: { online: true },
        create: { sessionId: session.id, userId: String(target.id), userName: target.name, online: true },
    });
    await attendanceHook("recordJoin", session.id);
    const attendeeCount = await prisma.liveAttendee.count({ where: { sessionId: session.id } });
    return {
        sessionId: session.id,
        userId: attendee.userId,
        userName: attendee.userName,
        firstJoinedAt: attendee.createdAt,
        attendeeCount,
    };
}

/** Recording status and link (set by the Jibri callback). */
async function getRecording(id) {
    const session = await requireSession(id);
    let status = "NOT_AVAILABLE";
    if (session.recordingUrl) status = "READY";
    else if (session.status === STATUS.LIVE) status = "RECORDING_IN_PROGRESS";
    else if (session.status === STATUS.ENDED) status = "PROCESSING";
    return {
        sessionId: session.id,
        status,
        recordingUrl: session.recordingUrl ?? null,
        readyAt: session.recordingReadyAt ?? null,
    };
}

/** Jibri webhook: stores the finished recording URL. */
async function saveRecording({ sessionId, recordingUrl }) {
    const session = await requireSession(sessionId);
    const updated = await prisma.liveSession.update({
        where: { id: session.id },
        data: { recordingUrl, recordingReadyAt: new Date() },
    });
    return { sessionId: updated.id, recordingUrl: updated.recordingUrl, readyAt: updated.recordingReadyAt };
}

/**
 * Jitsi room JWT for the signed-in user (Prosody token auth).
 * Learners may join only while the session is live; the host and admins may
 * also open the room before it starts. Admins and instructors are moderators.
 */
async function createJoinToken(id, user, env = process.env) {
    const secret = env.JITSI_JWT_SECRET;
    const appId = env.JITSI_APP_ID;
    const domain = env.JITSI_DOMAIN;
    if (!secret || !appId || !domain) {
        throw new SessionError(503, "JITSI_NOT_CONFIGURED", "Live video is not configured on this server.");
    }

    const session = await requireSession(id);
    if (session.status === STATUS.ENDED) throw new SessionError(409, "SESSION_ENDED", "This session has already ended.");
    const canPrejoin = isAdmin(user) || isHost(session, user);
    if (session.status !== STATUS.LIVE && !canPrejoin) {
        throw new SessionError(409, "SESSION_NOT_LIVE", "This session has not started yet.");
    }

    const moderator = isAdmin(user) || (roleOf(user) === "instructor" && isHost(session, user));
    const room = roomName(session.id);
    const now = Math.floor(Date.now() / 1000);
    const exp = now + JOIN_TOKEN_TTL_SECONDS;
    const token = jwt.sign(
        {
            aud: "jitsi",
            iss: appId,
            sub: domain,
            room,
            nbf: now - 10,
            exp,
            moderator,
            context: {
                user: {
                    id: String(user.id),
                    name: user.name || user.email || "Participant",
                    email: user.email || undefined,
                    moderator: moderator ? "true" : "false",
                },
                features: { recording: moderator, livestreaming: false },
            },
        },
        secret,
        { algorithm: "HS256" }
    );

    return {
        sessionId: session.id,
        token,
        room,
        domain,
        url: `https://${domain}/${room}?jwt=${token}`,
        moderator,
        expiresAt: new Date(exp * 1000).toISOString(),
    };
}

module.exports = {
    STATUS,
    SessionError,
    roomName,
    createSession,
    listSessions,
    getSession,
    updateSession,
    deleteSession,
    startSession,
    endSession,
    markAttendance,
    getRecording,
    saveRecording,
    createJoinToken,
};
