// J9: handlers for search, publish/unpublish, media upload and nested
// modules/lessons. Business rules live in services/courseCatalogService.
const { z } = require("zod");
const service = require("../services/courseCatalogService");

const id = (name) => z.coerce.number({ invalid_type_error: `${name} must be a number` }).int().positive(`${name} must be a positive number`);
const httpsUrl = z
    .string()
    .trim()
    .url("url must be a valid URL")
    .max(2048)
    .refine((v) => /^https:\/\//i.test(v), "url must use https");

const searchSchema = z
    .object({
        q: z.string().trim().max(100).optional(),
        category: z.string().trim().max(100).optional(),
        minPrice: z.coerce.number().min(0).optional(),
        maxPrice: z.coerce.number().min(0).optional(),
        sort: z.enum(["newest", "price_asc", "price_desc", "title"]).optional().default("newest"),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
        page: z.coerce.number().int().min(1).optional().default(1),
        limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    })
    .refine((v) => v.minPrice === undefined || v.maxPrice === undefined || v.minPrice <= v.maxPrice, {
        message: "minPrice must not be more than maxPrice",
        path: ["minPrice"],
    });

const mediaSchema = z.union([
    z.object({ url: httpsUrl }).strict(),
    z
        .object({
            fileName: z.string().trim().min(1).max(200),
            contentType: z.string().trim().toLowerCase(),
            sizeBytes: z.coerce.number().int().positive("sizeBytes must be more than 0"),
        })
        .strict(),
]);

const moduleCreate = z.object({
    title: z.string().trim().min(2, "title must be at least 2 characters long").max(200),
    description: z.string().trim().max(5000).optional(),
    order: z.coerce.number().int().min(0).optional(),
});
const moduleUpdate = z
    .object({
        title: z.string().trim().min(2).max(200).optional(),
        description: z.string().trim().max(5000).nullable().optional(),
        order: z.coerce.number().int().min(0).optional(),
    })
    .strict()
    .refine((v) => Object.keys(v).length > 0, "Send at least one field to update.");

const lessonFields = {
    description: z.string().trim().max(5000).nullable().optional(),
    content: z.string().max(200000).nullable().optional(),
    videoUrl: httpsUrl.nullable().optional(),
    duration: z.string().trim().max(50).nullable().optional(),
    durationSeconds: z.coerce.number().min(0).optional(),
    completionThreshold: z.coerce.number().min(1).max(100).optional(),
    order: z.coerce.number().int().min(0).optional(),
};
const lessonCreate = z.object({ title: z.string().trim().min(2, "title must be at least 2 characters long").max(200), ...lessonFields }).strict();
const lessonUpdate = z
    .object({ title: z.string().trim().min(2).max(200).optional(), ...lessonFields })
    .strict()
    .refine((v) => Object.keys(v).length > 0, "Send at least one field to update.");

function validationError(res, error) {
    const issue = error.issues[0];
    const field = issue.path.join(".") || undefined;
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(field ? { field } : {}) });
}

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

const ids = (params) => ({
    courseId: parse(id("Course id"), params.id),
    ...(params.moduleId !== undefined ? { moduleId: parse(id("Module id"), params.moduleId) } : {}),
    ...(params.lessonId !== undefined ? { lessonId: parse(id("Lesson id"), params.lessonId) } : {}),
});

function handle(label, fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof ValidationFailure) return validationError(res, error.zodError);
            if (error instanceof service.CourseApiError) {
                return res.status(error.status).json({
                    success: false,
                    code: error.code,
                    message: error.message,
                    ...(error.field ? { field: error.field } : {}),
                });
            }
            console.error(`[courses] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const ok = (res, data, status = 200, extra = {}) => res.status(status).json({ success: true, ...extra, data });

const search = handle("search", async (req, res) => {
    const query = parse(searchSchema, req.query);
    const result = await service.searchCourses(query, req.user);
    return ok(res, result.items, 200, { pagination: result.pagination });
});

const publish = handle("publish", async (req, res) => {
    const { courseId } = ids(req.params);
    const { course, changed } = await service.publishCourse(courseId);
    return ok(res, course, 200, { message: changed ? "Course published" : "Course is already published" });
});

const unpublish = handle("unpublish", async (req, res) => {
    const { courseId } = ids(req.params);
    const { course, changed } = await service.unpublishCourse(courseId);
    return ok(res, course, 200, { message: changed ? "Course unpublished" : "Course is already unpublished" });
});

const media = (kind) =>
    handle(`${kind} upload`, async (req, res) => {
        const { courseId } = ids(req.params);
        const body = parse(mediaSchema, req.body || {});
        if (body.url) {
            const result = await service.attachMediaUrl(courseId, kind, body.url);
            return ok(res, result.course, 200, { message: `Course ${kind} saved`, fileUrl: result.fileUrl });
        }
        const upload = await service.createMediaUpload(courseId, kind, body);
        return ok(res, upload, 201, {
            message: `Upload the file with PUT to uploadUrl, then call this endpoint again with { "url": fileUrl }.`,
        });
    });

const listModules = handle("list modules", async (req, res) => {
    const { courseId } = ids(req.params);
    const modules = await service.listModules(courseId, req.user);
    return ok(
        res,
        modules.map(({ _count, ...m }) => ({ ...m, lessonCount: _count?.lessons ?? 0 }))
    );
});
const getModule = handle("get module", async (req, res) => {
    const { courseId, moduleId } = ids(req.params);
    return ok(res, await service.getModule(courseId, moduleId, req.user));
});
const createModule = handle("create module", async (req, res) => {
    const { courseId } = ids(req.params);
    return ok(res, await service.createModule(courseId, parse(moduleCreate, req.body || {})), 201, { message: "Module created" });
});
const updateModule = handle("update module", async (req, res) => {
    const { courseId, moduleId } = ids(req.params);
    return ok(res, await service.updateModule(courseId, moduleId, parse(moduleUpdate, req.body || {})), 200, { message: "Module updated" });
});
const deleteModule = handle("delete module", async (req, res) => {
    const { courseId, moduleId } = ids(req.params);
    await service.deleteModule(courseId, moduleId);
    return res.status(200).json({ success: true, message: "Module deleted" });
});

const listLessons = handle("list lessons", async (req, res) => {
    const { courseId, moduleId } = ids(req.params);
    return ok(res, await service.listLessons(courseId, moduleId, req.user));
});
const getLesson = handle("get lesson", async (req, res) => {
    const { courseId, moduleId, lessonId } = ids(req.params);
    return ok(res, await service.getLesson(courseId, moduleId, lessonId, req.user));
});
const createLesson = handle("create lesson", async (req, res) => {
    const { courseId, moduleId } = ids(req.params);
    return ok(res, await service.createLesson(courseId, moduleId, parse(lessonCreate, req.body || {})), 201, { message: "Lesson created" });
});
const updateLesson = handle("update lesson", async (req, res) => {
    const { courseId, moduleId, lessonId } = ids(req.params);
    return ok(res, await service.updateLesson(courseId, moduleId, lessonId, parse(lessonUpdate, req.body || {})), 200, { message: "Lesson updated" });
});
const deleteLesson = handle("delete lesson", async (req, res) => {
    const { courseId, moduleId, lessonId } = ids(req.params);
    await service.deleteLesson(courseId, moduleId, lessonId);
    return res.status(200).json({ success: true, message: "Lesson deleted" });
});

module.exports = {
    search,
    publish,
    unpublish,
    uploadThumbnail: media("thumbnail"),
    uploadVideo: media("video"),
    listModules,
    getModule,
    createModule,
    updateModule,
    deleteModule,
    listLessons,
    getLesson,
    createLesson,
    updateLesson,
    deleteLesson,
};
