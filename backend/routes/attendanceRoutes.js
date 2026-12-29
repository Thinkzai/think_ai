const express = require("express");
const prisma = require("../config/database");
const requireRole = require("../middleware/requireRole");

const router = express.Router();
const allowedStatuses = ["PRESENT", "TARDY", "ABSENT", "EXCUSED"];

function normalizeAttendanceStatus(status) {
  // Existing local records may still contain the previous policy value, LATE.
  return status === "LATE" ? "TARDY" : status;
}

function parseSessionDate(value) {
  const dateText = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) {
    throw new Error("sessionDate must use YYYY-MM-DD format");
  }
  return new Date(`${dateText}T00:00:00.000Z`);
}

router.get("/ta/register", requireRole(["TA", "Instructor", "Admin"]), async (req, res) => {
  try {
    const sessionDate = parseSessionDate(req.query.sessionDate || new Date().toISOString().slice(0, 10));
    const sessionTitle = String(req.query.sessionTitle || "TA session").trim() || "TA session";
    const enrollments = await prisma.enrollment.findMany({
      where: { courseAccess: true, enrollmentStatus: "ENROLLED" },
      include: {
        batch: { include: { course: { select: { title: true } } } },
        attendanceRecords: { where: { sessionDate, sessionTitle }, select: { id: true, status: true, notes: true } }
      },
      orderBy: { studentName: "asc" }
    });

    const data = enrollments.map((enrollment) => ({
      enrollmentId: enrollment.id,
      studentName: enrollment.studentName,
      studentEmail: enrollment.studentEmail,
      courseTitle: enrollment.batch.course.title,
      status: normalizeAttendanceStatus(enrollment.attendanceRecords[0]?.status || "PRESENT"),
      notes: enrollment.attendanceRecords[0]?.notes || ""
    }));
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || "Could not load attendance register" });
  }
});

router.put("/ta/record", requireRole(["TA", "Instructor", "Admin"]), async (req, res) => {
  try {
    const enrollmentId = Number(req.body?.enrollmentId);
    const sessionTitle = String(req.body?.sessionTitle || "").trim();
    const status = String(req.body?.status || "").toUpperCase();
    const sessionDate = parseSessionDate(req.body?.sessionDate);

    if (!Number.isInteger(enrollmentId) || enrollmentId <= 0) throw new Error("A valid enrollmentId is required");
    if (!sessionTitle) throw new Error("sessionTitle is required");
    if (!allowedStatuses.includes(status)) throw new Error("Status must be PRESENT, TARDY, ABSENT, or EXCUSED");

    const enrollment = await prisma.enrollment.findFirst({
      where: { id: enrollmentId, courseAccess: true, enrollmentStatus: "ENROLLED" },
      select: { id: true }
    });
    if (!enrollment) throw new Error("The selected learner does not have an active enrollment");

    const record = await prisma.attendanceRecord.upsert({
      where: { enrollmentId_sessionDate_sessionTitle: { enrollmentId, sessionDate, sessionTitle } },
      create: {
        enrollmentId,
        sessionDate,
        sessionTitle,
        status,
        notes: typeof req.body?.notes === "string" ? req.body.notes.trim() || null : null,
        recordedBy: req.user?.email || req.user?.id || "TA"
      },
      update: {
        status,
        notes: typeof req.body?.notes === "string" ? req.body.notes.trim() || null : null,
        recordedBy: req.user?.email || req.user?.id || "TA"
      }
    });
    return res.status(200).json({ success: true, message: "Attendance saved", data: record });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || "Could not save attendance" });
  }
});

router.get("/ta/report", requireRole(["TA", "Instructor", "Admin"]), async (req, res) => {
  try {
    const [attendanceGroups, pendingGrades, gradedSubmissions, activeModules, activeAssessments] = await Promise.all([
      prisma.attendanceRecord.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.assessmentSubmission.count({ where: { status: "SUBMITTED" } }),
      prisma.assessmentSubmission.aggregate({
        where: { status: "GRADED" },
        _count: { _all: true },
        _avg: { percentage: true }
      }),
      prisma.module.count(),
      prisma.assessment.count({ where: { status: "ACTIVE" } })
    ]);

    const attendance = { PRESENT: 0, TARDY: 0, ABSENT: 0, EXCUSED: 0 };
    attendanceGroups.forEach((group) => {
      const normalizedStatus = normalizeAttendanceStatus(group.status);
      attendance[normalizedStatus] = (attendance[normalizedStatus] || 0) + group._count._all;
    });

    return res.status(200).json({
      success: true,
      data: {
        attendance: { ...attendance, total: Object.values(attendance).reduce((sum, count) => sum + count, 0) },
        grading: {
          pending: pendingGrades,
          graded: gradedSubmissions._count._all,
          averagePercentage: gradedSubmissions._avg.percentage ? Number(gradedSubmissions._avg.percentage.toFixed(1)) : null
        },
        coursework: { activeModules, activeAssessments }
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Could not load TA report" });
  }
});

router.get("/ta/attendance-report", requireRole(["TA", "Instructor", "Admin"]), async (req, res) => {
  try {
    const where = {};
    const status = String(req.query.status || '').toUpperCase();
    if (allowedStatuses.includes(status)) where.status = status;
    if (req.query.from || req.query.to) {
      where.sessionDate = {};
      if (req.query.from) where.sessionDate.gte = parseSessionDate(req.query.from);
      if (req.query.to) where.sessionDate.lte = parseSessionDate(req.query.to);
    }
    const rows = await prisma.attendanceRecord.findMany({ where, include: { enrollment: { select: { studentName: true, studentEmail: true, batch: { include: { course: { select: { title: true } } } } } } }, orderBy: [{ sessionDate: 'desc' }, { enrollment: { studentName: 'asc' } }] });
    const data = rows.map((row) => ({ studentName: row.enrollment.studentName, studentEmail: row.enrollment.studentEmail, courseTitle: row.enrollment.batch.course.title, sessionDate: row.sessionDate.toISOString().slice(0, 10), sessionTitle: row.sessionTitle, status: normalizeAttendanceStatus(row.status), notes: row.notes || '' }));
    return res.json({ success: true, data });
  } catch (error) { return res.status(400).json({ success: false, message: error.message || 'Could not load attendance report.' }); }
});

// ============================================================
// J18: attendance APIs. Attendance is taken automatically from live classes
// (services/attendanceService.js); staff only correct records, with a reason.
// ============================================================
const { authenticateToken } = require("../middleware/lmsLegacyAccess");
const attendance = require("../services/attendanceService");

/**
 * @swagger
 * tags:
 *   name: Attendance
 *   description: >
 *     J18 - automatic attendance from live classes. Joining within 1 minute of
 *     the start is Present, later is Late (with minutes), never joining is
 *     Absent when the class ends. Staff correct records with a reason.
 */
function attendanceHandler(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (error) {
      if (error instanceof attendance.AttendanceError) {
        const { status, code, message, field } = error;
        return res.status(status).json({ success: false, code, message, ...(field ? { field } : {}) });
      }
      return next(error);
    }
  };
}
const viewer = (req) => req.lmsUser || null;

/**
 * @swagger
 * /api/attendance/mark:
 *   post:
 *     tags: [Attendance]
 *     summary: Mark yourself in a live class, or (staff) correct a record
 *     description: >
 *       Learner: send { sessionId } while the class is live; the server decides
 *       Present or Late from the time. Staff: send { sessionId, enrollmentId,
 *       status, reason } to correct one record; the change is audit-logged.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           example: { sessionId: "6f1c2a9e-1b2c-4d5e-8f90-123456789abc", enrollmentId: 12, status: PRESENT, reason: "Joined from a classmate's phone" }
 *     responses:
 *       200:
 *         description: Attendance recorded or corrected
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 corrected: true
 *                 previousStatus: ABSENT
 *                 record: { id: 41, sessionId: "6f1c2a9e-1b2c-4d5e-8f90-123456789abc", enrollmentId: 12, status: PRESENT, label: Present, joinedAt: null, lateMinutes: null, source: CORRECTED, note: "Joined from a classmate's phone" }
 *       400: { description: Missing or invalid field (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: "Not in the class's batch (NOT_ENROLLED) or not staff (FORBIDDEN)" }
 *       404: { description: "Class or learner not found (SESSION_NOT_FOUND, ENROLLMENT_NOT_FOUND)" }
 *       409: { description: "Class not live (SESSION_NOT_LIVE) or not linked to a batch (SESSION_NOT_TRACKED)" }
 */
router.post("/mark", authenticateToken, attendanceHandler(async (req, res) => {
  res.json({ success: true, data: await attendance.mark(viewer(req), req.body || {}) });
}));

/**
 * @swagger
 * /api/attendance/sessions:
 *   get:
 *     tags: [Attendance]
 *     summary: Live classes with attendance counts (staff)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: courseId, schema: { type: integer } }
 *       - { in: query, name: batchId, schema: { type: integer } }
 *       - { in: query, name: status, schema: { type: string, enum: [scheduled, live, ended] } }
 *     responses:
 *       200:
 *         description: Classes, newest first
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 - id: "6f1c2a9e-1b2c-4d5e-8f90-123456789abc"
 *                   title: "Python - Loops (Live)"
 *                   status: ended
 *                   startedAt: "2026-12-28T10:00:00.000Z"
 *                   batch: { id: 10, name: "Python - Jan 2027" }
 *                   course: { id: 10, title: "Python Programming for Beginners" }
 *                   tracked: true
 *                   counts: { present: 15, late: 3, absent: 2, excused: 0 }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Learners cannot list classes (FORBIDDEN) }
 */
router.get("/sessions", authenticateToken, attendanceHandler(async (req, res) => {
  res.json({ success: true, data: await attendance.listSessions(viewer(req), req.query) });
}));

/**
 * @swagger
 * /api/attendance/session/{id}:
 *   get:
 *     tags: [Attendance]
 *     summary: Every learner in one class with Present, Late or Absent (staff)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Class roster and totals. While the class is live, learners who have not joined show NOT_JOINED.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 session: { id: "6f1c2a9e-1b2c-4d5e-8f90-123456789abc", title: "Python - Loops (Live)", status: ended, startedAt: "2026-12-28T10:00:00.000Z", batch: { id: 10, name: "Python - Jan 2027" }, course: { id: 10, title: "Python Programming for Beginners" } }
 *                 tracked: true
 *                 students:
 *                   - { enrollmentId: 12, studentName: Aarav Mehta, studentEmail: aarav@example.com, status: TARDY, label: Late, joinedAt: "2026-12-28T10:07:00.000Z", lateMinutes: 7, source: AUTO, note: null }
 *                 totals: { students: 20, present: 15, late: 3, absent: 2, excused: 0, notJoined: 0, attendancePercentage: 90 }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Learners cannot see the whole class (FORBIDDEN) }
 *       404: { description: Class not found (SESSION_NOT_FOUND) }
 */
router.get("/session/:id", authenticateToken, attendanceHandler(async (req, res) => {
  res.json({ success: true, data: await attendance.getSessionAttendance(viewer(req), req.params.id) });
}));

/**
 * @swagger
 * /api/attendance/session/{id}/batch:
 *   put:
 *     tags: [Attendance]
 *     summary: Link a live class to its batch so attendance is tracked (admin or instructor)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           example: { batchId: 10 }
 *     responses:
 *       200:
 *         description: Class linked. Joins so far are recorded, and absentees too if it has ended.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data: { id: "6f1c2a9e-1b2c-4d5e-8f90-123456789abc", title: "Python - Loops (Live)", status: live, batch: { id: 10, name: "Python - Jan 2027" }, course: { id: 10, title: "Python Programming for Beginners" } }
 *       400: { description: batchId invalid (VALIDATION_ERROR) }
 *       403: { description: Not an admin or instructor (FORBIDDEN) }
 *       404: { description: Class or batch not found }
 *       409: { description: Already has attendance for another batch (ATTENDANCE_EXISTS) }
 */
router.put("/session/:id/batch", authenticateToken, attendanceHandler(async (req, res) => {
  res.json({ success: true, data: await attendance.setSessionBatch(viewer(req), req.params.id, req.body?.batchId) });
}));

/**
 * @swagger
 * /api/attendance/user/{id}:
 *   get:
 *     tags: [Attendance]
 *     summary: "One learner's classes, today's status and attendance % per course"
 *     description: Use "me" for the signed-in learner. Learners can only see their own; staff can see anyone.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, example: me } }
 *     responses:
 *       200:
 *         description: Attendance per course
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 user: { id: 13, name: Aarav Mehta, email: learner@example.com }
 *                 today: [{ sessionId: "6f1c2a9e-1b2c-4d5e-8f90-123456789abc", title: "Python - Loops (Live)", status: PRESENT, label: Present, joinedAt: "2026-12-28T10:00:20.000Z", lateMinutes: null }]
 *                 courses:
 *                   - course: { id: 10, title: "Python Programming for Beginners" }
 *                     classesHeld: 10
 *                     attended: 9
 *                     late: 1
 *                     absent: 1
 *                     attendancePercentage: 90
 *                     requiredPercentage: 75
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: "Someone else's attendance (FORBIDDEN)" }
 *       404: { description: User not found (USER_NOT_FOUND) }
 */
router.get("/user/:id", authenticateToken, attendanceHandler(async (req, res) => {
  res.json({ success: true, data: await attendance.getUserAttendance(viewer(req), req.params.id) });
}));

/**
 * @swagger
 * /api/attendance/report/{sessionId}/csv:
 *   get:
 *     tags: [Attendance]
 *     summary: "Download one class's attendance as CSV (staff)"
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: sessionId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: CSV file that opens in Excel
 *         content:
 *           text/csv:
 *             example: "Student,Email,Status,Joined at,Minutes late,Recorded,Note\r\nAarav Mehta,aarav@example.com,Late,2026-12-28T10:07:00.000Z,7,Automatic,\r\n"
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Learners cannot download class reports (FORBIDDEN) }
 *       404: { description: Class not found (SESSION_NOT_FOUND) }
 */
router.get("/report/:sessionId/csv", authenticateToken, attendanceHandler(async (req, res) => {
  const { filename, csv } = await attendance.sessionCsv(viewer(req), req.params.sessionId);
  res.set({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store",
  });
  res.send(csv);
}));

/**
 * @swagger
 * /api/attendance/summary:
 *   get:
 *     tags: [Attendance]
 *     summary: Attendance totals per batch and learners below the minimum (staff)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: courseId, schema: { type: integer } }
 *       - { in: query, name: batchId, schema: { type: integer } }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *     responses:
 *       200:
 *         description: Summary of classes that have ended
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 totals: { classesHeld: 12, present: 200, late: 20, absent: 18, excused: 2, attendancePercentage: 92 }
 *                 requiredPercentage: 75
 *                 batches: [{ batch: { id: 10, name: "Python - Jan 2027" }, course: { id: 10, title: "Python Programming for Beginners" }, classesHeld: 12, present: 200, late: 20, absent: 18, excused: 2, attendancePercentage: 92 }]
 *                 belowRequired: [{ enrollmentId: 31, studentName: Kumar, studentEmail: kumar@example.com, attendancePercentage: 50 }]
 *       400: { description: Bad filter (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Learners cannot see the summary (FORBIDDEN) }
 */
router.get("/summary", authenticateToken, attendanceHandler(async (req, res) => {
  res.json({ success: true, data: await attendance.getSummary(viewer(req), req.query) });
}));

module.exports = router;
