// J11: handlers for assessment questions, results and analytics.
const { z } = require("zod");
const service = require("../services/assessmentApiService");

const positiveId = (name) =>
    z.coerce.number({ invalid_type_error: `${name} must be a number` }).int(`${name} must be a whole number`).positive(`${name} must be a positive number`);
const text = (name, max) => z.string({ required_error: `${name} is required` }).trim().min(1, `${name} is required`).max(max);

const optionSchema = z.object({ optionText: text("optionText", 1000), isCorrect: z.boolean({ required_error: "isCorrect is required" }) }).strict();
const optionsSchema = z
    .array(optionSchema)
    .min(2, "options must contain at least 2 options")
    .max(10, "options can have at most 10 options")
    .refine((opts) => opts.filter((o) => o.isCorrect).length === 1, "options must have exactly one correct option")
    .refine((opts) => new Set(opts.map((o) => o.optionText.toLowerCase())).size === opts.length, "options must not repeat the same text");
const testCaseSchema = z
    .object({
        input: z.string().max(100000).optional(),
        expectedOutput: z.string({ required_error: "expectedOutput is required" }).max(100000),
        marks: z.coerce.number().positive().max(100).optional(),
        isHidden: z.boolean().optional(),
    })
    .strict();
const testCasesSchema = z.array(testCaseSchema).min(1, "testCases must contain at least 1 test case").max(50);

const editable = {
    title: z.string().trim().max(200).nullable().optional(),
    questionText: text("questionText", 5000).optional(),
    marks: z.coerce.number().int("marks must be a whole number").min(1, "marks must be at least 1").max(100).optional(),
    order: z.coerce.number().int().min(0).optional(),
    difficulty: z.enum(["EASY", "MEDIUM", "HARD"]).nullable().optional(),
    explanation: z.string().max(5000).nullable().optional(),
    problemStatement: z.string().max(20000).nullable().optional(),
    inputFormat: z.string().max(5000).nullable().optional(),
    outputFormat: z.string().max(5000).nullable().optional(),
    constraints: z.string().max(5000).nullable().optional(),
    supportedLanguages: z.array(z.string().trim().min(1).max(30)).min(1).max(20).optional(),
    starterCode: z.record(z.string().max(20000)).optional(),
};

const createQuestionSchema = z
    .object({
        questionType: z.enum(["MCQ", "CODING"]).optional().default("MCQ"),
        ...editable,
        questionText: text("questionText", 5000),
        options: optionsSchema.optional(),
        testCases: testCasesSchema.optional(),
    })
    .strict()
    .superRefine((v, ctx) => {
        if (v.questionType === "MCQ" && !v.options) ctx.addIssue({ code: "custom", path: ["options"], message: "MCQ questions need options" });
        if (v.questionType === "MCQ" && v.testCases) ctx.addIssue({ code: "custom", path: ["testCases"], message: "MCQ questions do not have test cases" });
        if (v.questionType === "CODING" && !v.testCases) ctx.addIssue({ code: "custom", path: ["testCases"], message: "CODING questions need at least 1 test case" });
        if (v.questionType === "CODING" && v.options) ctx.addIssue({ code: "custom", path: ["options"], message: "CODING questions do not have options" });
    });

const updateQuestionSchema = z
    .object({ ...editable, options: optionsSchema.optional(), testCases: testCasesSchema.optional() })
    .strict()
    .refine((v) => Object.keys(v).length > 0, "Send at least one field to update.");

const resultsSchema = z.object({
    enrollmentId: positiveId("enrollmentId").optional(),
    status: z.string().trim().toUpperCase().pipe(z.enum(["IN_PROGRESS", "GRADING", "EVALUATING", "GRADED", "FAILED", "SUBMITTED"])).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

class ValidationFailure extends Error {
    constructor(error) {
        super("validation");
        this.zodError = error;
    }
}
function parse(schema, value) {
    const result = schema.safeParse(value);
    if (!result.success) throw new ValidationFailure(result.error);
    return result.data;
}

function handle(label, fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof ValidationFailure) {
                const issue = error.zodError.issues[0];
                const field = issue.path.join(".") || undefined;
                return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(field ? { field } : {}) });
            }
            if (error instanceof service.AssessmentApiError) {
                return res.status(error.status).json({
                    success: false,
                    code: error.code,
                    message: error.message,
                    ...(error.field ? { field: error.field } : {}),
                    ...(error.details ? { details: error.details } : {}),
                });
            }
            console.error(`[assessments] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const assessmentId = (req) => parse(positiveId("Assessment id"), req.params.id);
const questionId = (req) => parse(positiveId("Question id"), req.params.questionId);

const addQuestion = handle("add question", async (req, res) => {
    const id = assessmentId(req);
    const body = parse(createQuestionSchema, req.body || {});
    const { question, totalMarks } = await service.addQuestion(id, body);
    return res.status(201).json({ success: true, message: "Question added", totalMarks, data: question });
});

const updateQuestion = handle("update question", async (req, res) => {
    const id = assessmentId(req);
    const qid = questionId(req);
    const body = parse(updateQuestionSchema, req.body || {});
    const { question, totalMarks } = await service.updateQuestion(id, qid, body);
    return res.status(200).json({ success: true, message: "Question updated", ...(totalMarks !== undefined ? { totalMarks } : {}), data: question });
});

const deleteQuestion = handle("delete question", async (req, res) => {
    const { totalMarks } = await service.deleteQuestion(assessmentId(req), questionId(req));
    return res.status(200).json({ success: true, message: "Question deleted", totalMarks });
});

const results = handle("results", async (req, res) => {
    const id = assessmentId(req);
    const query = parse(resultsSchema, req.query);
    return res.status(200).json({ success: true, data: await service.getResults(id, req.lmsUser || req.user, query) });
});

const analytics = handle("analytics", async (req, res) => {
    return res.status(200).json({ success: true, data: await service.getAnalytics(assessmentId(req)) });
});

module.exports = { addQuestion, updateQuestion, deleteQuestion, results, analytics };
