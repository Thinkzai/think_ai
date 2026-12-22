// J10: enrollment API with batch capacity enforcement. Seats are counted and
// taken inside one transaction that locks the batch row, so two requests can
// never both take the last seat.
const prisma = require("../config/database");

const STATUS = Object.freeze({
    ENROLLED: "ENROLLED",
    SUSPENDED: "SUSPENDED",
    COMPLETED: "COMPLETED",
    CANCELLED: "CANCELLED",
});
const STATUSES = Object.values(STATUS);
/** Statuses that no longer hold a seat in the batch. */
const SEAT_FREE_STATUSES = ["CANCELLED", "DROPPED"];
/** Allowed status changes. Legacy "ACTIVE" rows behave like ENROLLED. */
const TRANSITIONS = Object.freeze({
    ENROLLED: ["SUSPENDED", "COMPLETED", "CANCELLED"],
    ACTIVE: ["ENROLLED", "SUSPENDED", "COMPLETED", "CANCELLED"],
    SUSPENDED: ["ENROLLED", "CANCELLED"],
    CANCELLED: ["ENROLLED"],
    DROPPED: ["ENROLLED"],
    COMPLETED: [],
});
const STAFF_ROLES = new Set(["admin", "superadmin", "instructor", "ta"]);

class EnrollmentError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isStaff = (user) => STAFF_ROLES.has(roleOf(user));
const isAdmin = (user) => ["admin", "superadmin"].includes(roleOf(user));
const sameEmail = (a, b) => Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const emailEquals = (email) => ({ equals: String(email).trim(), mode: "insensitive" });

const enrollmentSelect = {
    id: true,
    studentName: true,
    studentEmail: true,
    batchId: true,
    enrollmentStatus: true,
    courseAccess: true,
    enrolledAt: true,
    batch: {
        select: {
            id: true,
            name: true,
            courseId: true,
            instructorName: true,
            capacity: true,
            startDate: true,
            endDate: true,
            status: true,
            course: { select: { id: true, title: true, category: true, status: true } },
        },
    },
};

/** Seats currently held in a batch (cancelled / dropped rows do not count). */
function seatsTaken(db, batchId) {
    return db.enrollment.count({ where: { batchId, enrollmentStatus: { notIn: SEAT_FREE_STATUSES } } });
}

async function seatInfo(db, batch) {
    const taken = await seatsTaken(db, batch.id);
    return { capacity: batch.capacity, taken, left: Math.max(0, batch.capacity - taken) };
}

/** Locks the batch row until the transaction ends (no-op where raw SQL is unavailable). */
async function lockBatch(tx, batchId) {
    if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw`SELECT "id" FROM "Batch" WHERE "id" = ${batchId} FOR UPDATE`;
    }
}

function assertOpen(batch) {
    if (batch.course?.status !== "ACTIVE") {
        throw new EnrollmentError(409, "COURSE_NOT_PUBLISHED", "This course is not open for enrollment.");
    }
    if (batch.status !== "ACTIVE") {
        throw new EnrollmentError(409, "BATCH_INACTIVE", "This batch is not open for enrollment.");
    }
}

const batchWithCourse = { id: true, name: true, courseId: true, capacity: true, status: true, startDate: true, course: { select: { id: true, title: true, status: true } } };

/** Other open batches of the course that still have seats, earliest first. */
async function openBatches(db, courseId, excludeId) {
    const batches = await db.batch.findMany({
        where: { courseId, status: "ACTIVE", ...(excludeId ? { id: { not: excludeId } } : {}) },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        select: batchWithCourse,
    });
    const result = [];
    for (const batch of batches) {
        const seats = await seatInfo(db, batch);
        if (seats.left > 0) result.push({ ...batch, seats });
    }
    return result;
}

async function resolveStudent({ studentName, studentEmail, userId }) {
    if (userId !== undefined) {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
        if (!user) throw new EnrollmentError(404, "USER_NOT_FOUND", "User not found", { field: "userId" });
        return { studentName: studentName || user.name || user.email.split("@")[0], studentEmail: user.email.trim().toLowerCase() };
    }
    const email = String(studentEmail).trim().toLowerCase();
    if (studentName) return { studentName, studentEmail: email };
    const user = await prisma.user.findFirst({ where: { email: emailEquals(email) }, select: { name: true } });
    return { studentName: user?.name || email.split("@")[0], studentEmail: email };
}

/**
 * Enrolls a student into a batch, or into the first open batch of a course.
 * Full batch: 409 BATCH_FULL with open alternatives, unless autoAssign is set.
 * Course access stays locked; only a verified payment unlocks it.
 */
async function enroll(input, { courseAccess = false } = {}) {
    const student = await resolveStudent(input);
    // Only a course given: any open batch of that course is fine.
    const autoAssign = Boolean(input.autoAssign || !input.batchId);

    let batchId = input.batchId;
    let courseId = input.courseId;
    if (!batchId) {
        const course = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true, status: true } });
        if (!course) throw new EnrollmentError(404, "COURSE_NOT_FOUND", "Course not found", { field: "courseId" });
        const [first] = await openBatches(prisma, courseId);
        if (!first) throw new EnrollmentError(409, "NO_SEATS", "No open batch of this course has a free seat.");
        batchId = first.id;
    }

    return prisma.$transaction(async (tx) => {
        await lockBatch(tx, batchId);
        const batch = await tx.batch.findUnique({ where: { id: batchId }, select: batchWithCourse });
        if (!batch) throw new EnrollmentError(404, "BATCH_NOT_FOUND", "Batch not found", { field: "batchId" });
        if (courseId && batch.courseId !== courseId) {
            throw new EnrollmentError(400, "VALIDATION_ERROR", "batchId does not belong to courseId", { field: "batchId" });
        }
        assertOpen(batch);

        const existing = await tx.enrollment.findFirst({
            where: { studentEmail: emailEquals(student.studentEmail), batch: { courseId: batch.courseId }, enrollmentStatus: { notIn: SEAT_FREE_STATUSES } },
            select: { id: true, batchId: true },
        });
        if (existing) {
            throw new EnrollmentError(409, "ALREADY_ENROLLED", "This student is already enrolled in this course.", { details: { enrollmentId: existing.id, batchId: existing.batchId } });
        }

        let target = batch;
        const seats = await seatInfo(tx, batch);
        if (seats.left === 0) {
            const alternatives = await openBatches(tx, batch.courseId, batch.id);
            if (!autoAssign || alternatives.length === 0) {
                throw new EnrollmentError(409, "BATCH_FULL", alternatives.length ? "This batch is full. Pick another batch or send autoAssign: true." : "This batch is full and the course has no other open batch.", {
                    details: {
                        batchId: batch.id,
                        capacity: batch.capacity,
                        alternatives: alternatives.map((b) => ({ id: b.id, name: b.name, startDate: b.startDate, seatsLeft: b.seats.left })),
                    },
                });
            }
            target = alternatives[0];
            await lockBatch(tx, target.id);
            if ((await seatInfo(tx, target)).left === 0) {
                throw new EnrollmentError(409, "BATCH_FULL", "The other batches filled up. Please try again.");
            }
        }

        const created = await tx.enrollment.create({
            data: { ...student, batchId: target.id, enrollmentStatus: STATUS.ENROLLED, courseAccess },
            select: enrollmentSelect,
        });
        return { enrollment: created, movedFromBatchId: target.id === batch.id ? null : batch.id };
    });
}

async function getEnrollment(id, user) {
    const enrollment = await prisma.enrollment.findUnique({ where: { id }, select: enrollmentSelect });
    // Someone else's enrollment looks the same as a missing one.
    if (!enrollment || (!isStaff(user) && !sameEmail(user?.email, enrollment.studentEmail))) {
        throw new EnrollmentError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found");
    }
    return { ...enrollment, seats: enrollment.batch ? await seatInfo(prisma, enrollment.batch) : null };
}

/** Staff list everything (with filters); learners only ever get their own rows. */
async function listEnrollments({ status, batchId, courseId, q, page, limit }, user) {
    const where = {};
    if (status) where.enrollmentStatus = status;
    if (batchId) where.batchId = batchId;
    if (courseId) where.batch = { courseId };
    if (q) {
        where.OR = [
            { studentEmail: { contains: q, mode: "insensitive" } },
            { studentName: { contains: q, mode: "insensitive" } },
        ];
    }
    if (!isStaff(user)) where.studentEmail = emailEquals(user.email);

    const paged = page !== undefined || limit !== undefined;
    const take = limit || 20;
    const skip = ((page || 1) - 1) * take;
    const [items, total] = await Promise.all([
        prisma.enrollment.findMany({ where, orderBy: { id: "desc" }, select: enrollmentSelect, ...(paged ? { skip, take } : {}) }),
        prisma.enrollment.count({ where }),
    ]);
    return { items, pagination: paged ? { page: page || 1, limit: take, total, totalPages: Math.ceil(total / take) } : { total } };
}

async function listForUser(userId, user) {
    if (!isStaff(user) && String(user?.id) !== String(userId)) {
        throw new EnrollmentError(403, "FORBIDDEN", "You can only view your own enrollments.");
    }
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
    if (!target) throw new EnrollmentError(404, "USER_NOT_FOUND", "User not found");
    return prisma.enrollment.findMany({ where: { studentEmail: emailEquals(target.email) }, orderBy: { id: "desc" }, select: enrollmentSelect });
}

/** Moves an enrollment through ENROLLED / SUSPENDED / COMPLETED / CANCELLED. */
async function changeStatus(id, nextStatus) {
    return prisma.$transaction(async (tx) => {
        const current = await tx.enrollment.findUnique({ where: { id }, select: { id: true, batchId: true, studentEmail: true, enrollmentStatus: true } });
        if (!current) throw new EnrollmentError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found");
        const from = String(current.enrollmentStatus || "").toUpperCase();
        if (from === nextStatus) {
            return { enrollment: await tx.enrollment.findUnique({ where: { id }, select: enrollmentSelect }), changed: false };
        }
        const allowed = TRANSITIONS[from] || [];
        if (!allowed.includes(nextStatus)) {
            throw new EnrollmentError(409, "INVALID_STATUS_CHANGE", `Cannot change an enrollment from ${from} to ${nextStatus}.`, { details: { from, to: nextStatus, allowed } });
        }
        // Coming back from CANCELLED needs a free seat again.
        if (SEAT_FREE_STATUSES.includes(from)) {
            await lockBatch(tx, current.batchId);
            const batch = await tx.batch.findUnique({ where: { id: current.batchId }, select: batchWithCourse });
            if ((await seatInfo(tx, batch)).left === 0) {
                throw new EnrollmentError(409, "BATCH_FULL", "This batch has no free seat to re-activate the enrollment.");
            }
            const other = await tx.enrollment.findFirst({
                where: { id: { not: id }, studentEmail: emailEquals(current.studentEmail), batch: { courseId: batch.courseId }, enrollmentStatus: { notIn: SEAT_FREE_STATUSES } },
                select: { id: true },
            });
            if (other) throw new EnrollmentError(409, "ALREADY_ENROLLED", "The student already has another active enrollment in this course.", { details: { enrollmentId: other.id } });
        }
        const enrollment = await tx.enrollment.update({ where: { id }, data: { enrollmentStatus: nextStatus }, select: enrollmentSelect });
        return { enrollment, changed: true };
    });
}

/** Deletes an enrollment that has no learning history; otherwise asks to cancel instead. */
async function removeEnrollment(id) {
    const enrollment = await prisma.enrollment.findUnique({
        where: { id },
        select: { id: true, certificate: { select: { id: true } }, _count: { select: { lessonProgress: true, assessmentSubmissions: true, attendanceRecords: true, lmsNotes: true } } },
    });
    if (!enrollment) throw new EnrollmentError(404, "ENROLLMENT_NOT_FOUND", "Enrollment not found");
    const counts = enrollment._count || {};
    const history = (counts.lessonProgress || 0) + (counts.assessmentSubmissions || 0) + (counts.attendanceRecords || 0) + (counts.lmsNotes || 0) + (enrollment.certificate ? 1 : 0);
    if (history > 0) {
        throw new EnrollmentError(409, "ENROLLMENT_HAS_HISTORY", "This enrollment has progress, submissions, attendance or a certificate. Set its status to CANCELLED instead.", {
            details: { ...counts, certificate: Boolean(enrollment.certificate) },
        });
    }
    await prisma.enrollment.delete({ where: { id } });
}

/**
 * Makes enrollments match the payment ledger: every captured payment gets an
 * enrollment with course access. Only verified payments are in the ledger.
 * Everyone syncs their own payments; admins can sync one user or everyone.
 */
async function syncFromPayments(user, { userId, email } = {}) {
    let where = { status: "CAPTURED", courseId: { not: null } };
    if (!isAdmin(user)) {
        where.OR = [{ userId: Number(user.id) || -1 }, { email: emailEquals(user.email) }];
    } else if (userId !== undefined || email) {
        where.OR = [...(userId !== undefined ? [{ userId }] : []), ...(email ? [{ email: emailEquals(email) }] : [])];
    }
    const payments = await prisma.payment.findMany({ where, orderBy: { createdAt: "asc" }, take: 500 });

    const summary = { checked: 0, created: [], unlocked: [], alreadyOk: 0, skipped: [], failed: [] };
    const seen = new Set();
    for (const payment of payments) {
        let studentEmail = payment.email;
        let studentName;
        if (payment.userId) {
            const payer = await prisma.user.findUnique({ where: { id: payment.userId }, select: { email: true, name: true } });
            if (payer) {
                studentEmail = payer.email;
                studentName = payer.name;
            }
        }
        if (!studentEmail) {
            summary.failed.push({ paymentId: payment.providerPaymentId, courseId: payment.courseId, code: "NO_EMAIL" });
            continue;
        }
        const key = `${studentEmail.toLowerCase()}:${payment.courseId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        summary.checked += 1;

        const enrollments = await prisma.enrollment.findMany({
            where: { studentEmail: emailEquals(studentEmail), batch: { courseId: payment.courseId } },
            select: { id: true, courseAccess: true, enrollmentStatus: true },
            orderBy: { id: "desc" },
        });
        const active = enrollments.find((e) => !SEAT_FREE_STATUSES.includes(String(e.enrollmentStatus).toUpperCase()));
        if (active) {
            if (active.courseAccess) summary.alreadyOk += 1;
            else {
                await prisma.enrollment.update({ where: { id: active.id }, data: { courseAccess: true } });
                summary.unlocked.push({ enrollmentId: active.id, courseId: payment.courseId, email: studentEmail });
            }
            continue;
        }
        if (enrollments.length > 0) {
            // An admin cancelled it on purpose (for example after a refund).
            summary.skipped.push({ enrollmentId: enrollments[0].id, courseId: payment.courseId, email: studentEmail, code: "ENROLLMENT_CANCELLED" });
            continue;
        }
        try {
            const { enrollment } = await enroll(
                { studentEmail, studentName, courseId: payment.courseId, autoAssign: true },
                { courseAccess: true }
            );
            summary.created.push({ enrollmentId: enrollment.id, courseId: payment.courseId, batchId: enrollment.batchId, email: studentEmail });
        } catch (error) {
            if (!(error instanceof EnrollmentError)) throw error;
            summary.failed.push({ paymentId: payment.providerPaymentId, courseId: payment.courseId, email: studentEmail, code: error.code });
        }
    }
    return summary;
}

module.exports = {
    EnrollmentError,
    STATUS,
    STATUSES,
    TRANSITIONS,
    isStaff,
    isAdmin,
    enroll,
    getEnrollment,
    listEnrollments,
    listForUser,
    changeStatus,
    removeEnrollment,
    syncFromPayments,
};
