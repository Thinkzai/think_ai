// J10: handlers for /api/enrollments. Rules live in services/enrollmentApiService.
const { z } = require("zod");
const service = require("../services/enrollmentApiService");

const positiveId = (name) =>
    z.coerce.number({ invalid_type_error: `${name} must be a number` }).int(`${name} must be a whole number`).positive(`${name} must be a positive number`);

const createSchema = z
    .object({
        studentName: z.string().trim().min(2, "studentName must be at least 2 characters long").max(100).optional(),
        studentEmail: z.string().trim().email("studentEmail must be a valid email").max(254).optional(),
        userId: positiveId("userId").optional(),
        batchId: positiveId("batchId").optional(),
        courseId: positiveId("courseId").optional(),
        autoAssign: z.boolean().optional().default(false),
    })
    .strict()
    .refine((v) => v.studentEmail || v.userId, { message: "Send studentEmail or userId", path: ["studentEmail"] })
    .refine((v) => v.batchId || v.courseId, { message: "Send batchId or courseId", path: ["batchId"] });

const listSchema = z.object({
    status: z.string().trim().toUpperCase().pipe(z.enum([...service.STATUSES, "ACTIVE", "DROPPED"])).optional(),
    batchId: positiveId("batchId").optional(),
    courseId: positiveId("courseId").optional(),
    q: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
});

const statusSchema = z
    .object({ status: z.string().trim().toUpperCase().pipe(z.enum(service.STATUSES, { errorMap: () => ({ message: `status must be one of: ${service.STATUSES.join(", ")}` }) })) })
    .strict();

const syncSchema = z
    .object({ userId: positiveId("userId").optional(), email: z.string().trim().email("email must be a valid email").optional() })
    .strict();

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
            if (error instanceof service.EnrollmentError) {
                return res.status(error.status).json({
                    success: false,
                    code: error.code,
                    message: error.message,
                    ...(error.field ? { field: error.field } : {}),
                    ...(error.details ? { details: error.details } : {}),
                });
            }
            console.error(`[enrollments] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const currentUser = (req) => req.lmsUser || req.user;

const create = handle("create", async (req, res) => {
    const body = parse(createSchema, req.body || {});
    const { enrollment, movedFromBatchId } = await service.enroll(body);
    return res.status(201).json({
        success: true,
        message: movedFromBatchId ? "The chosen batch was full, so the student was placed in the next open batch." : "Enrollment created",
        movedFromBatchId,
        data: enrollment,
    });
});

const list = handle("list", async (req, res) => {
    const query = parse(listSchema, req.query);
    const { items, pagination } = await service.listEnrollments(query, currentUser(req));
    return res.status(200).json({ success: true, pagination, data: items });
});

const getOne = handle("get", async (req, res) => {
    const id = parse(positiveId("Enrollment id"), req.params.id);
    return res.status(200).json({ success: true, data: await service.getEnrollment(id, currentUser(req)) });
});

const listForUser = handle("list for user", async (req, res) => {
    const userId = parse(positiveId("User id"), req.params.userId);
    return res.status(200).json({ success: true, data: await service.listForUser(userId, currentUser(req)) });
});

const changeStatus = handle("change status", async (req, res) => {
    const id = parse(positiveId("Enrollment id"), req.params.id);
    const { status } = parse(statusSchema, req.body || {});
    const { enrollment, changed } = await service.changeStatus(id, status);
    return res.status(200).json({ success: true, message: changed ? `Enrollment is now ${status}` : `Enrollment is already ${status}`, data: enrollment });
});

const remove = handle("delete", async (req, res) => {
    const id = parse(positiveId("Enrollment id"), req.params.id);
    await service.removeEnrollment(id);
    return res.status(200).json({ success: true, message: "Enrollment deleted" });
});

const sync = handle("sync", async (req, res) => {
    const user = currentUser(req);
    const body = parse(syncSchema, req.body || {});
    if (!service.isAdmin(user) && (body.userId !== undefined || body.email)) {
        return res.status(403).json({ success: false, code: "FORBIDDEN", message: "You can only sync your own enrollments." });
    }
    const summary = await service.syncFromPayments(user, body);
    return res.status(200).json({ success: true, data: summary });
});

module.exports = { create, list, getOne, listForUser, changeStatus, remove, sync };
