// J9: course catalog API - search, publish/unpublish, thumbnail/video upload,
// and modules/lessons nested under their course. Uses the same Course, Module
// and Lesson tables as /api/courses, /api/modules and /api/lessons.
const crypto = require("crypto");
const prisma = require("../config/database");

const PUBLISHED = "ACTIVE";
const UNPUBLISHED = "INACTIVE";
const STAFF_ROLES = new Set(["admin", "superadmin", "instructor", "ta"]);

const MEDIA_RULES = Object.freeze({
    thumbnail: {
        field: "thumbnail",
        maxBytes: 5 * 1024 * 1024,
        types: { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" },
    },
    video: {
        field: "videoUrl",
        maxBytes: 2 * 1024 * 1024 * 1024,
        types: { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" },
    },
});
const UPLOAD_URL_TTL_SECONDS = 15 * 60;

class CourseApiError extends Error {
    constructor(status, code, message, field) {
        super(message);
        this.status = status;
        this.code = code;
        if (field) this.field = field;
    }
}

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isStaff = (user) => STAFF_ROLES.has(roleOf(user));
const notFound = (what = "Course") => new CourseApiError(404, `${what.toUpperCase()}_NOT_FOUND`, `${what} not found`);

/** Loads a course the caller may see. Unpublished courses are hidden from non-staff. */
async function findVisibleCourse(courseId, user) {
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course || (course.status !== PUBLISHED && !isStaff(user))) throw notFound();
    return course;
}

async function findCourseModule(courseId, moduleId) {
    const mod = await prisma.module.findUnique({ where: { id: moduleId } });
    if (!mod || mod.courseId !== courseId) throw notFound("Module");
    return mod;
}

async function findModuleLesson(moduleId, lessonId) {
    const lesson = await prisma.lesson.findUnique({ where: { id: lessonId } });
    if (!lesson || lesson.moduleId !== moduleId) throw notFound("Lesson");
    return lesson;
}

// ---------------------------------------------------------------- search

const SORTS = {
    newest: [{ createdAt: "desc" }],
    price_asc: [{ price: "asc" }, { id: "asc" }],
    price_desc: [{ price: "desc" }, { id: "asc" }],
    title: [{ title: "asc" }, { id: "asc" }],
};

async function searchCourses({ q, category, minPrice, maxPrice, sort = "newest", page = 1, limit = 20, status }, user) {
    const where = {};
    if (q) {
        where.OR = [
            { title: { contains: q, mode: "insensitive" } },
            { description: { contains: q, mode: "insensitive" } },
            { category: { contains: q, mode: "insensitive" } },
            { instructorName: { contains: q, mode: "insensitive" } },
        ];
    }
    if (category) where.category = { equals: category, mode: "insensitive" };
    if (minPrice !== undefined || maxPrice !== undefined) {
        where.price = {};
        if (minPrice !== undefined) where.price.gte = minPrice;
        if (maxPrice !== undefined) where.price.lte = maxPrice;
    }
    // Learners and visitors only ever see published courses.
    where.status = isStaff(user) ? status || undefined : PUBLISHED;
    if (!where.status) delete where.status;

    const [items, total] = await Promise.all([
        prisma.course.findMany({
            where,
            orderBy: SORTS[sort] || SORTS.newest,
            skip: (page - 1) * limit,
            take: limit,
            include: { _count: { select: { modules: true } } },
        }),
        prisma.course.count({ where }),
    ]);
    return {
        items: items.map(({ _count, ...course }) => ({ ...course, moduleCount: _count?.modules ?? 0 })),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
}

// ---------------------------------------------------------------- publish

async function publishCourse(courseId) {
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) throw notFound();
    const lessonCount = await prisma.lesson.count({ where: { module: { courseId } } });
    if (lessonCount === 0) {
        throw new CourseApiError(409, "COURSE_EMPTY", "Add at least one module with one lesson before publishing.");
    }
    if (course.status === PUBLISHED) return { course, changed: false };
    const updated = await prisma.course.update({ where: { id: courseId }, data: { status: PUBLISHED } });
    return { course: updated, changed: true };
}

async function unpublishCourse(courseId) {
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) throw notFound();
    if (course.status === UNPUBLISHED) return { course, changed: false };
    const updated = await prisma.course.update({ where: { id: courseId }, data: { status: UNPUBLISHED } });
    return { course: updated, changed: true };
}

// ---------------------------------------------------------------- media

let s3Client = null;
function getS3() {
    if (!s3Client) {
        const { S3Client } = require("@aws-sdk/client-s3");
        s3Client = new S3Client({ region: process.env.AWS_S3_REGION || process.env.AWS_REGION || "ap-south-1" });
    }
    return s3Client;
}

function mediaBaseUrl(bucket) {
    const cdn = String(process.env.MEDIA_CDN_URL || "").trim().replace(/\/+$/, "");
    if (cdn) return cdn;
    const region = process.env.AWS_S3_REGION || process.env.AWS_REGION || "ap-south-1";
    return `https://${bucket}.s3.${region}.amazonaws.com`;
}

/** Attach an existing https URL to the course thumbnail or intro video. */
async function attachMediaUrl(courseId, kind, url) {
    const rule = MEDIA_RULES[kind];
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) throw notFound();
    const updated = await prisma.course.update({ where: { id: courseId }, data: { [rule.field]: url } });
    return { course: updated, fileUrl: url };
}

/**
 * Returns a presigned S3 PUT URL. The browser uploads the file straight to S3,
 * then calls this endpoint again with { url: fileUrl } to save it on the course.
 */
async function createMediaUpload(courseId, kind, { fileName, contentType, sizeBytes }) {
    const rule = MEDIA_RULES[kind];
    const ext = rule.types[contentType];
    if (!ext) {
        throw new CourseApiError(400, "UNSUPPORTED_MEDIA_TYPE", `contentType must be one of: ${Object.keys(rule.types).join(", ")}`, "contentType");
    }
    if (sizeBytes > rule.maxBytes) {
        throw new CourseApiError(413, "FILE_TOO_LARGE", `File is larger than ${Math.round(rule.maxBytes / (1024 * 1024))} MB.`, "sizeBytes");
    }
    const bucket = String(process.env.AWS_S3_BUCKET || "").trim();
    if (!bucket) throw new CourseApiError(503, "S3_NOT_CONFIGURED", "File uploads are not configured on this server.");

    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) throw notFound();

    const safeName = String(fileName || kind).replace(/\.[^.]*$/, "").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 60) || kind;
    const key = `courses/${courseId}/${kind}/${Date.now()}-${crypto.randomBytes(4).toString("hex")}-${safeName}.${ext}`;

    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
    const uploadUrl = await getSignedUrl(
        getS3(),
        new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentLength: sizeBytes }),
        { expiresIn: UPLOAD_URL_TTL_SECONDS }
    );
    return {
        uploadUrl,
        method: "PUT",
        headers: { "Content-Type": contentType },
        key,
        fileUrl: `${mediaBaseUrl(bucket)}/${key}`,
        expiresIn: UPLOAD_URL_TTL_SECONDS,
    };
}

// ---------------------------------------------------------------- modules

async function listModules(courseId, user) {
    await findVisibleCourse(courseId, user);
    return prisma.module.findMany({
        where: { courseId },
        orderBy: [{ order: "asc" }, { id: "asc" }],
        include: { _count: { select: { lessons: true } } },
    });
}

async function getModule(courseId, moduleId, user) {
    await findVisibleCourse(courseId, user);
    const mod = await findCourseModule(courseId, moduleId);
    const lessons = await prisma.lesson.findMany({
        where: { moduleId },
        orderBy: [{ order: "asc" }, { id: "asc" }],
        select: { id: true, title: true, duration: true, durationSeconds: true, order: true },
    });
    return { ...mod, lessons };
}

async function createModule(courseId, data) {
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course) throw notFound();
    let order = data.order;
    if (order === undefined) {
        const last = await prisma.module.findFirst({ where: { courseId }, orderBy: { order: "desc" } });
        order = last ? last.order + 1 : 1;
    }
    return prisma.module.create({ data: { ...data, order, courseId } });
}

async function updateModule(courseId, moduleId, data) {
    await findCourseModule(courseId, moduleId);
    return prisma.module.update({ where: { id: moduleId }, data });
}

async function deleteModule(courseId, moduleId) {
    await findCourseModule(courseId, moduleId);
    await prisma.module.delete({ where: { id: moduleId } });
}

// ---------------------------------------------------------------- lessons

const LESSON_OUTLINE = { id: true, moduleId: true, title: true, duration: true, durationSeconds: true, order: true };

/** Staff, or a learner whose enrollment in this course has access turned on. */
async function canReadLessonContent(courseId, user) {
    if (isStaff(user)) return true;
    if (!user?.email) return false;
    const enrollment = await prisma.enrollment.findFirst({
        where: {
            studentEmail: { equals: String(user.email), mode: "insensitive" },
            courseAccess: true,
            batch: { courseId },
        },
        select: { id: true },
    });
    return Boolean(enrollment);
}

async function listLessons(courseId, moduleId, user) {
    await findVisibleCourse(courseId, user);
    await findCourseModule(courseId, moduleId);
    const full = await canReadLessonContent(courseId, user);
    return prisma.lesson.findMany({
        where: { moduleId },
        orderBy: [{ order: "asc" }, { id: "asc" }],
        // Visitors get the outline only; video and text need course access.
        ...(full ? {} : { select: LESSON_OUTLINE }),
    });
}

async function getLesson(courseId, moduleId, lessonId, user) {
    await findVisibleCourse(courseId, user);
    await findCourseModule(courseId, moduleId);
    const lesson = await findModuleLesson(moduleId, lessonId);
    if (!user) throw new CourseApiError(401, "AUTH_REQUIRED", "Sign in to open this lesson.");
    if (!(await canReadLessonContent(courseId, user))) {
        throw new CourseApiError(403, "COURSE_ACCESS_REQUIRED", "Enroll in this course to open its lessons.");
    }
    return lesson;
}

async function createLesson(courseId, moduleId, data) {
    await findCourseModule(courseId, moduleId);
    let order = data.order;
    if (order === undefined) {
        const last = await prisma.lesson.findFirst({ where: { moduleId }, orderBy: { order: "desc" } });
        order = last ? last.order + 1 : 1;
    }
    return prisma.lesson.create({ data: { ...data, order, moduleId } });
}

async function updateLesson(courseId, moduleId, lessonId, data) {
    await findCourseModule(courseId, moduleId);
    await findModuleLesson(moduleId, lessonId);
    return prisma.lesson.update({ where: { id: lessonId }, data });
}

async function deleteLesson(courseId, moduleId, lessonId) {
    await findCourseModule(courseId, moduleId);
    await findModuleLesson(moduleId, lessonId);
    await prisma.lesson.delete({ where: { id: lessonId } });
}

module.exports = {
    CourseApiError,
    MEDIA_RULES,
    isStaff,
    searchCourses,
    publishCourse,
    unpublishCourse,
    attachMediaUrl,
    createMediaUpload,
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
    _setS3ClientForTests(client) {
        s3Client = client;
    },
};
