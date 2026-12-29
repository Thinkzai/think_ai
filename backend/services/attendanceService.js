// J18: attendance from live classes, tracked automatically.
//
// Rules (agreed with the product owner):
// - A learner who joins within ATTENDANCE_LATE_AFTER_SECONDS (default 60) of
//   the moment the instructor started the class is PRESENT.
// - Joining later is LATE (stored as "TARDY", the team's existing value), with
//   the first join time and the minutes late. Rejoining never changes it.
// - When the class ends, every expected learner who never joined is ABSENT.
// - Expected learners = the class's batch enrollments that are active and
//   have course access. A class without a batch is not tracked.
// - Nobody takes a roll call. Staff may only correct a record, with a reason;
//   every correction is written to the audit log.
// - Attendance % = (present + late) / classes held, excused classes left out.
//   Certificates need ATTENDANCE_MIN_PERCENT (default 75) in courses that
//   have held live classes.
const prisma = require("../config/database");

const STATUS = Object.freeze({ PRESENT: "PRESENT", LATE: "TARDY", ABSENT: "ABSENT", EXCUSED: "EXCUSED" });
const LABELS = Object.freeze({ PRESENT: "Present", TARDY: "Late", ABSENT: "Absent", EXCUSED: "Excused", NOT_JOINED: "Not joined yet" });
const ATTENDED = new Set([STATUS.PRESENT, STATUS.LATE]);
const STAFF_ROLES = new Set(["admin", "superadmin", "instructor", "ta"]);
const MANAGER_ROLES = new Set(["admin", "superadmin", "instructor"]);
const INACTIVE_ENROLLMENT = ["CANCELLED", "SUSPENDED", "DROPPED"];
const TRACKED_SESSION_STATUSES = ["live", "ended"];

class AttendanceError extends Error {
    constructor(status, code, message, field) {
        super(message);
        this.status = status;
        this.code = code;
        if (field) this.field = field;
    }
}

const lateAfterSeconds = () => {
    const value = Number(process.env.ATTENDANCE_LATE_AFTER_SECONDS);
    return Number.isFinite(value) && value >= 0 ? value : 60;
};
const minPercent = () => {
    const value = Number(process.env.ATTENDANCE_MIN_PERCENT);
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : 75;
};

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isStaff = (user) => STAFF_ROLES.has(roleOf(user));
const labelOf = (status) => LABELS[status] || status;
const dayOf = (date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

function normalizeStatus(value) {
    const status = String(value || "").trim().toUpperCase();
    if (status === "LATE") return STATUS.LATE;
    if (Object.values(STATUS).includes(status)) return status;
    throw new AttendanceError(400, "VALIDATION_ERROR", "status must be PRESENT, LATE, ABSENT or EXCUSED.", "status");
}

function positiveId(value, field) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw new AttendanceError(400, "VALIDATION_ERROR", `${field} must be a positive whole number.`, field);
    return id;
}

function sessionIdOf(value) {
    const id = String(value || "").trim();
    if (!id || id.length > 128) throw new AttendanceError(400, "VALIDATION_ERROR", "A valid session id is required.", "sessionId");
    return id;
}

/** Present (or Late with minutes) for a first join at `joinedAt`. */
function classify(joinedAt, startedAt) {
    if (!startedAt) return { status: STATUS.PRESENT, lateMinutes: null };
    const lateBy = joinedAt.getTime() - new Date(startedAt).getTime();
    if (lateBy <= lateAfterSeconds() * 1000) return { status: STATUS.PRESENT, lateMinutes: null };
    return { status: STATUS.LATE, lateMinutes: Math.max(1, Math.floor(lateBy / 60000)) };
}

async function loadSession(sessionId) {
    const session = await prisma.liveSession.findUnique({
        where: { id: sessionIdOf(sessionId) },
        include: { batch: { select: { id: true, name: true, course: { select: { id: true, title: true } } } } },
    });
    if (!session) throw new AttendanceError(404, "SESSION_NOT_FOUND", "Live class not found.");
    return session;
}

/** Learners expected in a class: active enrollments of its batch with course access. */
function expectedEnrollments(batchId) {
    return prisma.enrollment.findMany({
        where: { batchId, courseAccess: true, enrollmentStatus: { notIn: INACTIVE_ENROLLMENT } },
        select: { id: true, studentName: true, studentEmail: true },
        orderBy: { studentName: "asc" },
    });
}

/** Map live-class user ids to their enrollment in the class's batch (by email). */
async function enrollmentsByUserId(batchId, userIds) {
    const ids = [...new Set(userIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length) return new Map();
    const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
    if (!users.length) return new Map();
    const enrollments = await prisma.enrollment.findMany({
        where: {
            batchId,
            enrollmentStatus: { notIn: INACTIVE_ENROLLMENT },
            OR: users.map((u) => ({ studentEmail: { equals: u.email, mode: "insensitive" } })),
        },
        select: { id: true, studentEmail: true },
    });
    const byEmail = new Map(enrollments.map((e) => [e.studentEmail.toLowerCase(), e]));
    const result = new Map();
    for (const u of users) {
        const enrollment = byEmail.get(String(u.email).toLowerCase());
        if (enrollment) result.set(String(u.id), enrollment);
    }
    return result;
}

/**
 * Creates or updates the class record for one learner. The (enrollment, date,
 * title) key from the TA register is kept, so a hand-made record for the same
 * class is reused; two classes with the same title on one day get the start
 * time added to the title.
 */
async function writeRecord(session, enrollmentId, data) {
    const sessionDate = dayOf(new Date(session.startedAt || session.createdAt));
    const existing = await prisma.attendanceRecord.findUnique({
        where: { sessionId_enrollmentId: { sessionId: session.id, enrollmentId } },
    });
    if (existing) return prisma.attendanceRecord.update({ where: { id: existing.id }, data });

    const sameTitle = await prisma.attendanceRecord.findUnique({
        where: { enrollmentId_sessionDate_sessionTitle: { enrollmentId, sessionDate, sessionTitle: session.title } },
    });
    if (sameTitle && !sameTitle.sessionId) {
        // A record made by hand for this class: link it, keep its status unless automatic.
        return prisma.attendanceRecord.update({
            where: { id: sameTitle.id },
            data: sameTitle.source === "AUTO" || data.source === "CORRECTED"
                ? { ...data, sessionId: session.id }
                : { sessionId: session.id, joinedAt: data.joinedAt ?? sameTitle.joinedAt },
        });
    }
    const time = new Date(session.startedAt || session.createdAt).toISOString().slice(11, 16);
    const sessionTitle = sameTitle ? `${session.title} (${time} UTC)` : session.title;
    try {
        return await prisma.attendanceRecord.create({
            data: { sessionId: session.id, enrollmentId, sessionDate, sessionTitle, ...data },
        });
    } catch (error) {
        if (error?.code !== "P2002") throw error;
        // Created at the same moment by another join event: update that one.
        const row = await prisma.attendanceRecord.findUnique({
            where: { sessionId_enrollmentId: { sessionId: session.id, enrollmentId } },
        });
        if (!row) throw error;
        return row.source === "AUTO" ? prisma.attendanceRecord.update({ where: { id: row.id }, data }) : row;
    }
}

/**
 * Brings the class records in line with who has joined (LiveAttendee).
 * Only automatic records are written; corrected or hand-made ones are kept.
 */
async function syncSession(sessionOrId) {
    const session = typeof sessionOrId === "string" ? await loadSession(sessionOrId) : sessionOrId;
    if (!session.batchId || !TRACKED_SESSION_STATUSES.includes(session.status)) return { synced: 0 };

    const attendees = await prisma.liveAttendee.findMany({ where: { sessionId: session.id } });
    const map = await enrollmentsByUserId(session.batchId, attendees.map((a) => a.userId));
    const existing = await prisma.attendanceRecord.findMany({
        where: { sessionId: session.id },
        select: { enrollmentId: true, source: true, status: true, joinedAt: true },
    });
    const byEnrollment = new Map(existing.map((r) => [r.enrollmentId, r]));

    let synced = 0;
    for (const attendee of attendees) {
        const enrollment = map.get(String(attendee.userId));
        if (!enrollment) continue; // instructor, guest, or not in this batch
        const record = byEnrollment.get(enrollment.id);
        if (record && record.source !== "AUTO") continue;
        if (record && record.status !== STATUS.ABSENT && record.joinedAt) continue; // first join already counted
        const joinedAt = new Date(attendee.createdAt);
        const { status, lateMinutes } = classify(joinedAt, session.startedAt);
        await writeRecord(session, enrollment.id, { status, lateMinutes, joinedAt, source: "AUTO", recordedBy: "system" });
        synced += 1;
    }
    return { synced };
}

/** Called when a learner joins over the live socket or the session API. */
async function recordJoin(sessionId) {
    try {
        return await syncSession(String(sessionId));
    } catch (error) {
        // Attendance must never break joining a class.
        console.error("[attendance] could not record join:", error.message);
        return { synced: 0 };
    }
}

/** When a class ends: record joins, then mark expected learners who never joined as Absent. */
async function finalizeSession(sessionId) {
    const session = await loadSession(sessionId);
    if (!session.batchId) return { finalized: false, reason: "NO_BATCH", absent: 0 };
    if (session.status !== "ended") return { finalized: false, reason: "NOT_ENDED", absent: 0 };
    await syncSession(session);

    const [expected, records] = await Promise.all([
        expectedEnrollments(session.batchId),
        prisma.attendanceRecord.findMany({ where: { sessionId: session.id }, select: { enrollmentId: true } }),
    ]);
    const recorded = new Set(records.map((r) => r.enrollmentId));
    let absent = 0;
    for (const enrollment of expected) {
        if (recorded.has(enrollment.id)) continue;
        await writeRecord(session, enrollment.id, { status: STATUS.ABSENT, lateMinutes: null, joinedAt: null, source: "AUTO", recordedBy: "system" });
        absent += 1;
    }
    return { finalized: true, absent };
}

/** Safe wrapper for the class-ended hooks. */
async function onSessionEnded(sessionId) {
    try {
        return await finalizeSession(String(sessionId));
    } catch (error) {
        console.error("[attendance] could not finalize class:", error.message);
        return { finalized: false };
    }
}

/** Also record learners who were already waiting when the class starts. */
async function onSessionStarted(sessionId) {
    return recordJoin(sessionId);
}

function rowOf(enrollment, record, session) {
    const status = record ? record.status : session.status === "ended" ? STATUS.ABSENT : "NOT_JOINED";
    return {
        enrollmentId: enrollment.id,
        studentName: enrollment.studentName,
        studentEmail: enrollment.studentEmail,
        status,
        label: labelOf(status),
        joinedAt: record?.joinedAt ?? null,
        lateMinutes: record?.lateMinutes ?? null,
        source: record?.source ?? null,
        note: record?.notes ?? null,
    };
}

function totalsOf(rows) {
    const totals = { students: rows.length, present: 0, late: 0, absent: 0, excused: 0, notJoined: 0 };
    for (const row of rows) {
        if (row.status === STATUS.PRESENT) totals.present += 1;
        else if (row.status === STATUS.LATE) totals.late += 1;
        else if (row.status === STATUS.ABSENT) totals.absent += 1;
        else if (row.status === STATUS.EXCUSED) totals.excused += 1;
        else totals.notJoined += 1;
    }
    const counted = totals.students - totals.excused;
    totals.attendancePercentage = counted > 0 ? Math.round(((totals.present + totals.late) / counted) * 100) : null;
    return totals;
}

function sessionInfo(session) {
    return {
        id: session.id,
        title: session.title,
        status: session.status,
        startedAt: session.status === "scheduled" ? null : session.startedAt,
        endedAt: session.endedAt ?? null,
        scheduledAt: session.scheduledAt ?? null,
        durationMinutes: session.durationMinutes ?? null,
        batch: session.batch ? { id: session.batch.id, name: session.batch.name } : null,
        course: session.batch?.course ?? null,
        lateAfterSeconds: lateAfterSeconds(),
    };
}

function assertStaff(user) {
    if (!user) throw new AttendanceError(401, "AUTH_REQUIRED", "Please sign in to continue.");
    if (!isStaff(user)) throw new AttendanceError(403, "FORBIDDEN", "Only staff can see attendance for a whole class.");
}

/** GET /attendance/session/:id - every expected learner with Present / Late / Absent. */
async function getSessionAttendance(user, sessionId) {
    assertStaff(user);
    const session = await loadSession(sessionId);
    if (!session.batchId) {
        return { session: sessionInfo(session), tracked: false, students: [], totals: totalsOf([]) };
    }
    await syncSession(session);
    const [expected, records] = await Promise.all([
        expectedEnrollments(session.batchId),
        prisma.attendanceRecord.findMany({ where: { sessionId: session.id } }),
    ]);
    const byEnrollment = new Map(records.map((r) => [r.enrollmentId, r]));
    // Learners who joined but are no longer expected (e.g. access removed) still show.
    const extra = records.filter((r) => !expected.some((e) => e.id === r.enrollmentId)).map((r) => r.enrollmentId);
    const others = extra.length
        ? await prisma.enrollment.findMany({ where: { id: { in: extra } }, select: { id: true, studentName: true, studentEmail: true } })
        : [];
    const students = [...expected, ...others].map((e) => rowOf(e, byEnrollment.get(e.id), session));
    return { session: sessionInfo(session), tracked: true, students, totals: totalsOf(students) };
}

/** Attendance % for one enrollment over the classes its batch has held. null = no classes held. */
async function percentForEnrollment(enrollmentId) {
    const enrollment = await prisma.enrollment.findUnique({ where: { id: enrollmentId }, select: { id: true, batchId: true } });
    if (!enrollment) return null;
    const held = await prisma.liveSession.findMany({
        where: { batchId: enrollment.batchId, status: "ended" },
        select: { id: true },
    });
    if (!held.length) return null;
    const records = await prisma.attendanceRecord.findMany({
        where: { enrollmentId, sessionId: { in: held.map((s) => s.id) } },
        select: { status: true },
    });
    const excused = records.filter((r) => r.status === STATUS.EXCUSED).length;
    const attended = records.filter((r) => ATTENDED.has(r.status)).length;
    const counted = held.length - excused;
    return counted > 0 ? Math.round((attended / counted) * 100) : null;
}

/** Certificate rule: { applicable, percentage, required, requirementMet }. */
async function certificateRequirement(enrollmentId) {
    const percentage = await percentForEnrollment(enrollmentId);
    const required = minPercent();
    if (percentage === null) return { applicable: false, percentage: null, required, requirementMet: true };
    return { applicable: true, percentage, required, requirementMet: percentage >= required };
}

/** GET /attendance/user/:id ("me" works) - a learner's classes, today's status and % per course. */
async function getUserAttendance(user, userIdValue) {
    if (!user) throw new AttendanceError(401, "AUTH_REQUIRED", "Please sign in to continue.");
    const userId = userIdValue === "me" ? Number(user.id) : positiveId(userIdValue, "userId");
    if (!isStaff(user) && Number(user.id) !== userId) {
        throw new AttendanceError(403, "FORBIDDEN", "You can only see your own attendance.");
    }
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
    if (!target) throw new AttendanceError(404, "USER_NOT_FOUND", "User not found.");

    const enrollments = await prisma.enrollment.findMany({
        where: { studentEmail: { equals: target.email, mode: "insensitive" }, enrollmentStatus: { notIn: INACTIVE_ENROLLMENT } },
        select: { id: true, batchId: true, batch: { select: { id: true, name: true, course: { select: { id: true, title: true } } } } },
    });
    const today = dayOf(new Date()).getTime();
    const courses = [];
    for (const enrollment of enrollments) {
        const sessions = await prisma.liveSession.findMany({
            where: { batchId: enrollment.batchId, status: { in: TRACKED_SESSION_STATUSES } },
            orderBy: { startedAt: "desc" },
        });
        for (const s of sessions.filter((x) => x.status === "live")) await syncSession({ ...s, batch: null });
        const records = await prisma.attendanceRecord.findMany({
            where: { enrollmentId: enrollment.id, sessionId: { in: sessions.map((s) => s.id) } },
        });
        const byId = new Map(records.map((r) => [r.sessionId, r]));
        const classes = sessions.map((s) => {
            const record = byId.get(s.id);
            const status = record ? record.status : s.status === "ended" ? STATUS.ABSENT : "NOT_JOINED";
            return {
                sessionId: s.id,
                title: s.title,
                classStatus: s.status,
                startedAt: s.startedAt,
                today: dayOf(new Date(s.startedAt)).getTime() === today,
                status,
                label: labelOf(status),
                joinedAt: record?.joinedAt ?? null,
                lateMinutes: record?.lateMinutes ?? null,
            };
        });
        const held = classes.filter((c) => c.classStatus === "ended");
        const excused = held.filter((c) => c.status === STATUS.EXCUSED).length;
        const attended = held.filter((c) => ATTENDED.has(c.status)).length;
        const counted = held.length - excused;
        courses.push({
            enrollmentId: enrollment.id,
            course: enrollment.batch.course,
            batch: { id: enrollment.batch.id, name: enrollment.batch.name },
            classesHeld: held.length,
            attended,
            late: held.filter((c) => c.status === STATUS.LATE).length,
            absent: held.filter((c) => c.status === STATUS.ABSENT).length,
            attendancePercentage: counted > 0 ? Math.round((attended / counted) * 100) : null,
            requiredPercentage: minPercent(),
            classes,
        });
    }
    const todayClasses = courses.flatMap((c) => c.classes.filter((x) => x.today).map((x) => ({ ...x, course: c.course })));
    return { user: target, today: todayClasses, courses };
}

/** GET /attendance/sessions - classes for the attendance pages (newest first). */
async function listSessions(user, { batchId, courseId, status } = {}) {
    assertStaff(user);
    const where = {};
    if (batchId !== undefined) where.batchId = positiveId(batchId, "batchId");
    if (courseId !== undefined) where.batch = { courseId: positiveId(courseId, "courseId") };
    if (status) where.status = String(status).toLowerCase();
    const sessions = await prisma.liveSession.findMany({
        where,
        orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
        take: 200,
        include: { batch: { select: { id: true, name: true, course: { select: { id: true, title: true } } } } },
    });
    const ids = sessions.map((s) => s.id);
    const groups = ids.length
        ? await prisma.attendanceRecord.groupBy({ by: ["sessionId", "status"], where: { sessionId: { in: ids } }, _count: { _all: true } })
        : [];
    return sessions.map((s) => {
        const counts = { present: 0, late: 0, absent: 0, excused: 0 };
        for (const g of groups.filter((x) => x.sessionId === s.id)) {
            if (g.status === STATUS.PRESENT) counts.present += g._count._all;
            else if (g.status === STATUS.LATE) counts.late += g._count._all;
            else if (g.status === STATUS.ABSENT) counts.absent += g._count._all;
            else if (g.status === STATUS.EXCUSED) counts.excused += g._count._all;
        }
        return { ...sessionInfo(s), tracked: Boolean(s.batchId), counts };
    });
}

/** GET /attendance/summary - totals, per course and batch, and learners below the minimum. */
async function getSummary(user, { courseId, batchId, from, to } = {}) {
    assertStaff(user);
    const where = { batchId: { not: null }, status: "ended" };
    if (batchId !== undefined) where.batchId = positiveId(batchId, "batchId");
    if (courseId !== undefined) where.batch = { courseId: positiveId(courseId, "courseId") };
    const range = {};
    for (const [key, value] of [["gte", from], ["lte", to]]) {
        if (!value) continue;
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) throw new AttendanceError(400, "VALIDATION_ERROR", `${key === "gte" ? "from" : "to"} must be a date.`);
        range[key] = key === "lte" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(date.getTime() + 86399999) : date;
    }
    if (Object.keys(range).length) where.startedAt = range;

    const sessions = await prisma.liveSession.findMany({
        where,
        include: { batch: { select: { id: true, name: true, course: { select: { id: true, title: true } } } } },
    });
    const records = sessions.length
        ? await prisma.attendanceRecord.findMany({
            where: { sessionId: { in: sessions.map((s) => s.id) } },
            select: { sessionId: true, status: true, enrollmentId: true, enrollment: { select: { studentName: true, studentEmail: true } } },
        })
        : [];

    const totals = { classesHeld: sessions.length, records: records.length, present: 0, late: 0, absent: 0, excused: 0 };
    const perBatch = new Map();
    const perLearner = new Map();
    const sessionBatch = new Map(sessions.map((s) => [s.id, s.batch]));
    for (const s of sessions) {
        if (!perBatch.has(s.batch.id)) {
            perBatch.set(s.batch.id, { batch: { id: s.batch.id, name: s.batch.name }, course: s.batch.course, classesHeld: 0, present: 0, late: 0, absent: 0, excused: 0 });
        }
        perBatch.get(s.batch.id).classesHeld += 1;
    }
    for (const r of records) {
        const key = r.status === STATUS.PRESENT ? "present" : r.status === STATUS.LATE ? "late" : r.status === STATUS.ABSENT ? "absent" : "excused";
        totals[key] += 1;
        const batch = sessionBatch.get(r.sessionId);
        perBatch.get(batch.id)[key] += 1;
        const learner = perLearner.get(r.enrollmentId) || {
            enrollmentId: r.enrollmentId, studentName: r.enrollment.studentName, studentEmail: r.enrollment.studentEmail,
            course: batch.course, batch: { id: batch.id, name: batch.name }, attended: 0, counted: 0,
        };
        if (r.status !== STATUS.EXCUSED) learner.counted += 1;
        if (ATTENDED.has(r.status)) learner.attended += 1;
        perLearner.set(r.enrollmentId, learner);
    }
    const rate = (x) => {
        const counted = x.present + x.late + x.absent;
        return counted ? Math.round(((x.present + x.late) / counted) * 100) : null;
    };
    const required = minPercent();
    const learners = [...perLearner.values()].map((l) => ({
        ...l, attendancePercentage: l.counted ? Math.round((l.attended / l.counted) * 100) : null,
    }));
    return {
        totals: { ...totals, attendancePercentage: rate(totals) },
        requiredPercentage: required,
        batches: [...perBatch.values()].map((b) => ({ ...b, attendancePercentage: rate(b) })),
        belowRequired: learners.filter((l) => l.attendancePercentage !== null && l.attendancePercentage < required)
            .sort((a, b) => a.attendancePercentage - b.attendancePercentage),
    };
}

/**
 * POST /attendance/mark.
 * - Learner: marks themself in a live class (same as joining it).
 * - Staff with enrollmentId + status + reason: corrects one record (audited).
 */
async function mark(user, body = {}) {
    if (!user) throw new AttendanceError(401, "AUTH_REQUIRED", "Please sign in to continue.");
    const session = await loadSession(body.sessionId);
    if (body.enrollmentId === undefined) return markSelf(user, session);
    return correct(user, session, body);
}

async function markSelf(user, session) {
    if (session.status !== "live") throw new AttendanceError(409, "SESSION_NOT_LIVE", "Attendance can only be marked while the class is live.");
    if (!session.batchId) throw new AttendanceError(409, "SESSION_NOT_TRACKED", "This class is not linked to a batch, so attendance is not tracked.");
    const map = await enrollmentsByUserId(session.batchId, [user.id]);
    const enrollment = map.get(String(user.id));
    if (!enrollment) throw new AttendanceError(403, "NOT_ENROLLED", "You are not enrolled in this class's batch.");
    await prisma.liveAttendee.upsert({
        where: { sessionId_userId: { sessionId: session.id, userId: String(user.id) } },
        update: { online: true },
        create: { sessionId: session.id, userId: String(user.id), userName: user.name || user.email || "Learner", online: true },
    });
    await syncSession(session);
    const record = await prisma.attendanceRecord.findUnique({ where: { sessionId_enrollmentId: { sessionId: session.id, enrollmentId: enrollment.id } } });
    return { corrected: false, record: recordView(record) };
}

async function correct(user, session, body) {
    if (!STAFF_ROLES.has(roleOf(user))) throw new AttendanceError(403, "FORBIDDEN", "Only staff can correct attendance.");
    const enrollmentId = positiveId(body.enrollmentId, "enrollmentId");
    const status = normalizeStatus(body.status);
    const reason = String(body.reason || "").trim();
    if (reason.length < 3) throw new AttendanceError(400, "VALIDATION_ERROR", "Give a short reason for the correction.", "reason");
    if (reason.length > 500) throw new AttendanceError(400, "VALIDATION_ERROR", "Keep the reason under 500 characters.", "reason");
    if (!session.batchId) throw new AttendanceError(409, "SESSION_NOT_TRACKED", "Link this class to a batch first.");
    if (session.status === "scheduled") throw new AttendanceError(409, "SESSION_NOT_STARTED", "This class has not started yet.");
    const enrollment = await prisma.enrollment.findFirst({ where: { id: enrollmentId, batchId: session.batchId }, select: { id: true } });
    if (!enrollment) throw new AttendanceError(404, "ENROLLMENT_NOT_FOUND", "This learner is not in the class's batch.");

    const before = await prisma.attendanceRecord.findUnique({ where: { sessionId_enrollmentId: { sessionId: session.id, enrollmentId } } });
    const record = await writeRecord(session, enrollmentId, {
        status,
        lateMinutes: status === STATUS.LATE ? before?.lateMinutes ?? null : null,
        source: "CORRECTED",
        notes: reason,
        recordedBy: user.email || String(user.id),
    });
    await prisma.adminAuditLog.create({
        data: {
            actorId: Number.isInteger(Number(user.id)) ? Number(user.id) : null,
            action: "attendance.correct",
            details: { sessionId: session.id, enrollmentId, from: before?.status ?? null, to: status, reason, actorRole: user.role },
        },
    }).catch((error) => console.error("[attendance] audit log failed:", error.message));
    return { corrected: true, previousStatus: before?.status ?? null, record: recordView(record) };
}

function recordView(record) {
    if (!record) return null;
    return {
        id: record.id,
        sessionId: record.sessionId,
        enrollmentId: record.enrollmentId,
        status: record.status,
        label: labelOf(record.status),
        joinedAt: record.joinedAt,
        lateMinutes: record.lateMinutes,
        source: record.source,
        note: record.notes,
    };
}

/** PUT /attendance/session/:id/batch - link a class to the batch it is for. */
async function setSessionBatch(user, sessionId, batchIdValue) {
    if (!user) throw new AttendanceError(401, "AUTH_REQUIRED", "Please sign in to continue.");
    const session = await loadSession(sessionId);
    const admin = ["admin", "superadmin"].includes(roleOf(user));
    const host = roleOf(user) === "instructor" && String(session.hostId) === String(user.id);
    if (!admin && !host && !MANAGER_ROLES.has(roleOf(user))) {
        throw new AttendanceError(403, "FORBIDDEN", "Only an admin or an instructor can link a class to a batch.");
    }
    const batchId = positiveId(batchIdValue, "batchId");
    const batch = await prisma.batch.findUnique({ where: { id: batchId }, select: { id: true } });
    if (!batch) throw new AttendanceError(404, "BATCH_NOT_FOUND", "Batch not found.");
    if (session.batchId && session.batchId !== batchId) {
        const records = await prisma.attendanceRecord.count({ where: { sessionId: session.id } });
        if (records) throw new AttendanceError(409, "ATTENDANCE_EXISTS", "This class already has attendance for another batch.");
    }
    await prisma.liveSession.update({ where: { id: session.id }, data: { batchId } });
    if (session.status === "ended") await finalizeSession(session.id);
    else await syncSession(session.id);
    return sessionInfo(await loadSession(session.id));
}

function csvCell(value) {
    let text = value === null || value === undefined ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // no spreadsheet formulas
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** GET /attendance/report/:sessionId/csv */
async function sessionCsv(user, sessionId) {
    const { session, students, totals } = await getSessionAttendance(user, sessionId);
    const lines = [
        ["Class", "Course", "Batch", "Started at", "Student", "Email", "Status", "Joined at", "Minutes late", "Recorded", "Note"].map(csvCell).join(","),
        ...students.map((s) => [
            session.title, session.course?.title, session.batch?.name,
            session.startedAt ? new Date(session.startedAt).toISOString() : "",
            s.studentName, s.studentEmail, s.label,
            s.joinedAt ? new Date(s.joinedAt).toISOString() : "", s.lateMinutes ?? "",
            s.source === "CORRECTED" ? "Corrected" : s.source === "AUTO" ? "Automatic" : s.source ? "Manual" : "", s.note,
        ].map(csvCell).join(",")),
        "",
        [`Total ${totals.students}`, `Present ${totals.present}`, `Late ${totals.late}`, `Absent ${totals.absent}`, `Excused ${totals.excused}`,
            `Attendance ${totals.attendancePercentage ?? "-"}%`].map(csvCell).join(","),
    ];
    const safeTitle = String(session.title).replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 60) || "class";
    return { filename: `attendance-${safeTitle}-${String(session.id).slice(0, 8)}.csv`, csv: `\uFEFF${lines.join("\r\n")}\r\n` };
}

module.exports = {
    STATUS,
    LABELS,
    AttendanceError,
    classify,
    recordJoin,
    syncSession,
    finalizeSession,
    onSessionEnded,
    onSessionStarted,
    getSessionAttendance,
    getUserAttendance,
    listSessions,
    getSummary,
    mark,
    setSessionBatch,
    sessionCsv,
    percentForEnrollment,
    certificateRequirement,
    minPercent,
    lateAfterSeconds,
};
