// J11: mounted at /api/assessments BEFORE routes/assessmentRoutes, so the
// improved /:id/analytics replaces the old one. Assessment CRUD stays in
// assessmentRoutes; learner start/submit + auto-grading stay in the LMS module.
const express = require("express");
const router = express.Router();
const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const c = require("../controllers/assessmentApiController");

// Roles are read from the database by authenticateToken, never from the token.
const signedIn = [authenticateToken];
const adminOnly = [authenticateToken, authorizeRoles("Admin")];
const staff = [authenticateToken, authorizeRoles("Admin", "Instructor")];

/**
 * @swagger
 * tags:
 *   name: Assessment Questions & Results
 *   description: |
 *     J11 - questions, results and analytics. Learners take an assessment with
 *     POST /api/assessments/{id}/start and POST /api/assessments/{id}/submit; the
 *     grading worker scores MCQ answers and runs coding test cases, then the
 *     attempt becomes GRADED (or FAILED). Assessment create/list/get/update/delete
 *     are under /api/assessments.
 * components:
 *   schemas:
 *     QuestionInput:
 *       type: object
 *       required: [questionText]
 *       properties:
 *         questionType: { type: string, enum: [MCQ, CODING], default: MCQ }
 *         questionText: { type: string, example: "Which keyword creates a subclass in Java?" }
 *         marks: { type: integer, minimum: 1, default: 1 }
 *         order: { type: integer }
 *         difficulty: { type: string, enum: [EASY, MEDIUM, HARD] }
 *         explanation: { type: string }
 *         options:
 *           type: array
 *           description: "MCQ only: 2-10 options, exactly one correct"
 *           items: { type: object, properties: { optionText: { type: string }, isCorrect: { type: boolean } } }
 *         testCases:
 *           type: array
 *           description: "CODING only: at least 1"
 *           items: { type: object, properties: { input: { type: string }, expectedOutput: { type: string }, marks: { type: number }, isHidden: { type: boolean } } }
 *         supportedLanguages: { type: array, items: { type: string } }
 *         starterCode: { type: object }
 *     AssessmentApiError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: ASSESSMENT_HAS_ATTEMPTS }
 *         message: { type: string }
 *         field: { type: string, nullable: true }
 *         details: { type: object, nullable: true }
 */

/**
 * @swagger
 * /api/assessments/{id}/questions:
 *   post:
 *     summary: Add a question (Admin)
 *     description: The question type must match the assessment type. totalMarks is recalculated. Locked once learners have attempts.
 *     tags: [Assessment Questions & Results]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/QuestionInput' } } } }
 *     responses:
 *       201: { description: Question added }
 *       400: { description: VALIDATION_ERROR (with field) }
 *       404: { description: ASSESSMENT_NOT_FOUND }
 *       409: { description: ASSESSMENT_HAS_ATTEMPTS }
 * /api/assessments/{id}/questions/{questionId}:
 *   patch:
 *     summary: Update a question (Admin)
 *     description: Wording (text, explanation, order, difficulty) can always change. Marks, options and test cases are locked once learners have attempts. options / testCases replace the whole set.
 *     tags: [Assessment Questions & Results]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: path, name: questionId, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: Updated }
 *       404: { description: QUESTION_NOT_FOUND }
 *       409: { description: ASSESSMENT_HAS_ATTEMPTS }
 *   delete:
 *     summary: Delete a question (Admin, only before any attempts)
 *     tags: [Assessment Questions & Results]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: path, name: questionId, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: ASSESSMENT_HAS_ATTEMPTS }
 */
router.post("/:id/questions", ...adminOnly, c.addQuestion);
router.patch("/:id/questions/:questionId", ...adminOnly, c.updateQuestion);
router.delete("/:id/questions/:questionId", ...adminOnly, c.deleteQuestion);

/**
 * @swagger
 * /api/assessments/{id}/results:
 *   get:
 *     summary: Assessment results
 *     description: |
 *       Learners get their own attempts, attempts left, best score, pass/fail and a
 *       per-question breakdown of the latest graded attempt. Staff get every attempt
 *       (paginated), or one learner in detail with enrollmentId.
 *     tags: [Assessment Questions & Results]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: enrollmentId, schema: { type: integer } }
 *       - { in: query, name: status, schema: { type: string, enum: [IN_PROGRESS, GRADING, EVALUATING, GRADED, FAILED] } }
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: limit, schema: { type: integer, maximum: 100 } }
 *     responses:
 *       200: { description: Results }
 *       403: { description: NOT_ENROLLED / FORBIDDEN }
 *       404: { description: ASSESSMENT_NOT_FOUND }
 * /api/assessments/{id}/analytics:
 *   get:
 *     summary: Assessment analytics (Admin, Instructor)
 *     description: Attempts by status, average/median/high/low score, pass rate (using the assessment's own pass mark), score distribution, average time, and per-question correct rates and option picks.
 *     tags: [Assessment Questions & Results]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     responses:
 *       200: { description: Analytics }
 *       404: { description: ASSESSMENT_NOT_FOUND }
 */
router.get("/:id/results", ...signedIn, c.results);
router.get("/:id/analytics", ...staff, c.analytics);

module.exports = router;
