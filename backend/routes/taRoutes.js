const express = require('express');
const prisma = require('../config/database');
const requireRole = require('../middleware/requireRole');

const router = express.Router();
const staffOnly = requireRole(['TA', 'Instructor', 'Admin']);
const parseScore = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) ? Number(value) : NaN;

// Only suggest a complete, already evaluated MCQ assessment; never infer marks
// for missing, mixed-type, or unevaluated answers.
function mcqSuggestedScore(submission) {
  const questions = submission.assessment?.questions;
  const answers = submission.answers;
  if (!Array.isArray(questions) || !questions.length || !Array.isArray(answers) || answers.length !== questions.length) return null;
  if (questions.some((q) => String(q.questionType).toUpperCase() !== 'MCQ')) return null;
  const byQuestion = new Map(answers.map((answer) => [answer.questionId, answer]));
  if (byQuestion.size !== questions.length) return null;
  let total = 0;
  for (const question of questions) {
    const marks = byQuestion.get(question.id)?.marksObtained;
    if (typeof question.marks !== 'number' || !Number.isFinite(question.marks) || question.marks < 0 || typeof marks !== 'number' || !Number.isFinite(marks) || marks < 0 || marks > question.marks) return null;
    total += marks;
  }
  return Number.isFinite(total) && total <= submission.totalMarks ? total : null;
}

function serialize(submission) {
  return {
    id: submission.id,
    assessmentTitle: submission.assessment.title,
    learnerName: submission.enrollment.studentName,
    learnerEmail: submission.enrollment.studentEmail,
    score: submission.score,
    totalMarks: submission.totalMarks,
    feedback: submission.feedback,
    submittedAt: submission.submittedAt,
    gradingDeadline: submission.gradingDeadline ?? null,
    status: submission.status,
    suggestedMcqScore: mcqSuggestedScore(submission),
    codingAnswers: (submission.answers || []).filter((answer) => answer.code && answer.language).map((answer) => ({ code: answer.code, language: answer.language, question: answer.question?.questionText || '' })),
    aiAssisted: submission.feedbackAiAssisted,
  };
}

router.get('/grading-queue', staffOnly, async (_req, res) => {
  try {
    const rows = await prisma.assessmentSubmission.findMany({
      where: { status: { in: ['SUBMITTED', 'GRADED'] } },
      include: {
        assessment: { select: { title: true, questions: { select: { id: true, questionType: true, marks: true } } } },
        answers: { include: { question: { select: { questionText: true } } } },
        enrollment: { select: { studentName: true, studentEmail: true } },
      },
      orderBy: [{ gradingDeadline: { sort: 'asc', nulls: 'last' } }, { submittedAt: 'asc' }, { id: 'asc' }],
    });
    res.json({ success: true, data: rows.map(serialize) });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Could not load the grading queue.' });
  }
});

// A grading deadline is independent of the learner's assessment timer.
router.patch('/submissions/:id/deadline', staffOnly, async (req, res) => {
  const id = Number(req.params.id);
  const value = req.body?.gradingDeadline;
  if (!Number.isInteger(id) || id <= 0 || (value !== null && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)))) {
    return res.status(400).json({ success: false, message: 'Provide a valid UTC grading deadline or null.' });
  }
  try {
    const result = await prisma.assessmentSubmission.updateMany({ where: { id }, data: { gradingDeadline: value === null ? null : new Date(value) } });
    if (!result.count) return res.status(404).json({ success: false, message: 'Submission not found.' });
    return res.json({ success: true, data: { id, gradingDeadline: value } });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not update the grading deadline.' });
  }
});

router.patch('/submissions/:id/grade', staffOnly, async (req, res) => {
  const id = Number(req.params.id);
  const score = parseScore(req.body?.score);
  const feedback = typeof req.body?.feedback === 'string' ? req.body.feedback.trim() : '';
  if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(score) || score < 0) {
    return res.status(400).json({ success: false, message: 'A valid submission and non-negative score are required.' });
  }
  try {
    const existing = await prisma.assessmentSubmission.findUnique({ where: { id }, select: { totalMarks: true } });
    if (!existing) return res.status(404).json({ success: false, message: 'Submission not found.' });
    if (score > existing.totalMarks) return res.status(400).json({ success: false, message: `Score cannot exceed ${existing.totalMarks}.` });
    const actor = String(req.user?.email || req.user?.id || req.user?.role || 'TA');
    const [row] = await prisma.$transaction([prisma.assessmentSubmission.update({
      where: { id },
      data: {
        score,
        percentage: existing.totalMarks ? Number(((score / existing.totalMarks) * 100).toFixed(2)) : 0,
        feedback: feedback || null,
        feedbackAiAssisted: req.body?.aiAssisted === true,
        gradedBy: req.user?.email || req.user?.id || req.user?.role || 'TA',
        gradedAt: new Date(),
        status: 'GRADED',
      },
      include: {
        assessment: { select: { title: true, questions: { select: { id: true, questionType: true, marks: true } } } },
        answers: { include: { question: { select: { questionText: true } } } },
        enrollment: { select: { studentName: true, studentEmail: true } },
      },
    }), prisma.gradingAuditEvent.create({ data: { submissionId: id, actor, aiAssisted: req.body?.aiAssisted === true } })]);
    res.json({ success: true, data: serialize(row), message: 'Grade saved.' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Could not save the grade.' });
  }
});

// Batch grading keeps validation and audit fields identical to single grading.
// The transaction makes the action all-or-nothing for the selected learners.
router.post('/submissions/bulk-grade', staffOnly, async (req, res) => {
  const submissions = Array.isArray(req.body?.submissions) ? req.body.submissions : [];
  if (!submissions.length || submissions.length > 100) {
    return res.status(400).json({ success: false, message: 'Select between 1 and 100 submissions.' });
  }
  try {
    const ids = submissions.map((item) => Number(item?.id));
    if (ids.some((id) => !Number.isInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
      return res.status(400).json({ success: false, message: 'Each selected submission must have a unique valid id.' });
    }
    const existing = await prisma.assessmentSubmission.findMany({ where: { id: { in: ids } }, select: { id: true, totalMarks: true } });
    if (existing.length !== ids.length) return res.status(404).json({ success: false, message: 'One or more submissions were not found.' });
    const marks = new Map(existing.map((item) => [item.id, item.totalMarks]));
    const normalized = submissions.map((item) => ({ item, id: Number(item.id), score: parseScore(item.score) }));
    for (const { id, score } of normalized) {
      if (!Number.isFinite(score) || score < 0 || score > marks.get(id)) return res.status(400).json({ success: false, message: `Invalid score for submission ${id}.` });
    }
    const now = new Date();
    const actor = String(req.user?.email || req.user?.id || req.user?.role || 'TA');
    await prisma.$transaction(normalized.flatMap(({ item, id, score }) => {
      const totalMarks = marks.get(id);
      const feedback = typeof item.feedback === 'string' ? item.feedback.trim() : '';
      return [prisma.assessmentSubmission.update({ where: { id }, data: { score, percentage: totalMarks ? Number(((score / totalMarks) * 100).toFixed(2)) : 0, feedback: feedback || null, feedbackAiAssisted: item.aiAssisted === true, gradedBy: actor, gradedAt: now, status: 'GRADED' } }), prisma.gradingAuditEvent.create({ data: { submissionId: id, actor, aiAssisted: item.aiAssisted === true } })];
    }));
    const rows = await prisma.assessmentSubmission.findMany({ where: { id: { in: ids } }, include: { assessment: { select: { title: true, questions: { select: { id: true, questionType: true, marks: true } } } }, answers: { include: { question: { select: { questionText: true } } } }, enrollment: { select: { studentName: true, studentEmail: true } } } });
    return res.json({ success: true, data: rows.map(serialize), message: `${rows.length} grades saved.` });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not save selected grades.' });
  }
});

module.exports = router;
