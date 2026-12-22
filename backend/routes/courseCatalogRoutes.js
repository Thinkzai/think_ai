// J9: mounted at /api/courses (and /api/v1/courses) BEFORE routes/courseRoutes,
// so /search is matched before /:id. Plain course CRUD stays in courseRoutes.
const express = require("express");
const router = express.Router();
const { authenticateToken, authorizeRoles } = require("../middleware/lmsLegacyAccess");
const { optionalAuth } = require("../middleware/optionalAuth");
const c = require("../controllers/courseCatalogController");

// Roles are read from the database by authenticateToken, never from the token.
const adminOnly = [authenticateToken, authorizeRoles("Admin")];

/**
 * @swagger
 * tags:
 *   name: Course Catalog
 *   description: J9 - search, publish, media upload, and modules/lessons nested under a course
 * components:
 *   schemas:
 *     CourseApiError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: COURSE_NOT_FOUND }
 *         message: { type: string }
 *         field: { type: string, nullable: true }
 *     MediaUpload:
 *       type: object
 *       properties:
 *         uploadUrl: { type: string, description: "Presigned S3 PUT URL (15 minutes)" }
 *         method: { type: string, example: PUT }
 *         headers: { type: object }
 *         key: { type: string, example: "courses/12/thumbnail/1766300000000-ab12cd34-cover.png" }
 *         fileUrl: { type: string }
 *         expiresIn: { type: integer, example: 900 }
 *   parameters:
 *     CourseId: { in: path, name: id, required: true, schema: { type: integer } }
 *     ModuleId: { in: path, name: moduleId, required: true, schema: { type: integer } }
 *     LessonId: { in: path, name: lessonId, required: true, schema: { type: integer } }
 */

/**
 * @swagger
 * /api/courses/search:
 *   get:
 *     summary: Search courses
 *     description: Visitors and learners see published courses only. Staff can also filter by status.
 *     tags: [Course Catalog]
 *     parameters:
 *       - { in: query, name: q, schema: { type: string }, description: "Matches title, description, category or instructor" }
 *       - { in: query, name: category, schema: { type: string } }
 *       - { in: query, name: minPrice, schema: { type: number } }
 *       - { in: query, name: maxPrice, schema: { type: number } }
 *       - { in: query, name: sort, schema: { type: string, enum: [newest, price_asc, price_desc, title] } }
 *       - { in: query, name: status, schema: { type: string, enum: [ACTIVE, INACTIVE] }, description: "Staff only" }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200: { description: Matching courses with pagination }
 *       400: { description: Invalid query, content: { application/json: { schema: { $ref: '#/components/schemas/CourseApiError' } } } }
 */
router.get("/search", optionalAuth, c.search);

/**
 * @swagger
 * /api/courses/{id}/publish:
 *   post:
 *     summary: Publish a course (Admin)
 *     description: Sets status to ACTIVE. The course needs at least one module with one lesson.
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }]
 *     responses:
 *       200: { description: Published }
 *       404: { description: COURSE_NOT_FOUND }
 *       409: { description: COURSE_EMPTY }
 * /api/courses/{id}/unpublish:
 *   patch:
 *     summary: Unpublish a course (Admin)
 *     description: Sets status to INACTIVE. Learners stop seeing it in the catalog.
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }]
 *     responses:
 *       200: { description: Unpublished }
 *       404: { description: COURSE_NOT_FOUND }
 */
router.post("/:id/publish", ...adminOnly, c.publish);
router.patch("/:id/unpublish", ...adminOnly, c.unpublish);

/**
 * @swagger
 * /api/courses/{id}/thumbnail:
 *   post:
 *     summary: Set the course thumbnail (Admin)
 *     description: |
 *       Two steps. 1) Send { fileName, contentType, sizeBytes } to get a presigned S3 upload URL
 *       (jpeg, png or webp, up to 5 MB) and PUT the file there. 2) Send { url: fileUrl } to save it.
 *       You can also send any https image URL directly in step 2.
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             oneOf:
 *               - { type: object, required: [url], properties: { url: { type: string } } }
 *               - { type: object, required: [fileName, contentType, sizeBytes], properties: { fileName: { type: string }, contentType: { type: string }, sizeBytes: { type: integer } } }
 *     responses:
 *       200: { description: URL saved on the course }
 *       201: { description: Upload URL created, content: { application/json: { schema: { $ref: '#/components/schemas/MediaUpload' } } } }
 *       400: { description: VALIDATION_ERROR or UNSUPPORTED_MEDIA_TYPE }
 *       413: { description: FILE_TOO_LARGE }
 *       503: { description: S3_NOT_CONFIGURED }
 * /api/courses/{id}/video:
 *   post:
 *     summary: Set the course intro video (Admin)
 *     description: Same two steps as the thumbnail. mp4, webm or mov, up to 2 GB.
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }]
 *     responses:
 *       200: { description: URL saved on the course }
 *       201: { description: Upload URL created }
 *       503: { description: S3_NOT_CONFIGURED }
 */
router.post("/:id/thumbnail", ...adminOnly, c.uploadThumbnail);
router.post("/:id/video", ...adminOnly, c.uploadVideo);

/**
 * @swagger
 * /api/courses/{id}/modules:
 *   get:
 *     summary: List a course's modules
 *     tags: [Course Catalog]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }]
 *     responses: { 200: { description: Modules in order }, 404: { description: COURSE_NOT_FOUND } }
 *   post:
 *     summary: Add a module (Admin)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }]
 *     requestBody:
 *       content: { application/json: { schema: { type: object, required: [title], properties: { title: { type: string }, description: { type: string }, order: { type: integer } } } } }
 *     responses: { 201: { description: Created } }
 * /api/courses/{id}/modules/{moduleId}:
 *   get:
 *     summary: Get a module with its lesson outline
 *     tags: [Course Catalog]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }]
 *     responses: { 200: { description: Module }, 404: { description: MODULE_NOT_FOUND } }
 *   put:
 *     summary: Update a module (Admin)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }]
 *     responses: { 200: { description: Updated } }
 *   delete:
 *     summary: Delete a module and its lessons (Admin)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }]
 *     responses: { 200: { description: Deleted } }
 */
router.get("/:id/modules", optionalAuth, c.listModules);
router.post("/:id/modules", ...adminOnly, c.createModule);
router.get("/:id/modules/:moduleId", optionalAuth, c.getModule);
router.put("/:id/modules/:moduleId", ...adminOnly, c.updateModule);
router.delete("/:id/modules/:moduleId", ...adminOnly, c.deleteModule);

/**
 * @swagger
 * /api/courses/{id}/modules/{moduleId}/lessons:
 *   get:
 *     summary: List lessons in a module
 *     description: Visitors get the outline only. Staff and enrolled learners with course access get full lessons.
 *     tags: [Course Catalog]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }]
 *     responses: { 200: { description: Lessons in order } }
 *   post:
 *     summary: Add a lesson (Admin)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }]
 *     requestBody:
 *       content: { application/json: { schema: { type: object, required: [title], properties: { title: { type: string }, description: { type: string }, content: { type: string }, videoUrl: { type: string }, duration: { type: string }, durationSeconds: { type: number }, order: { type: integer } } } } }
 *     responses: { 201: { description: Created } }
 * /api/courses/{id}/modules/{moduleId}/lessons/{lessonId}:
 *   get:
 *     summary: Get a full lesson (staff or enrolled learner)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }, { $ref: '#/components/parameters/LessonId' }]
 *     responses: { 200: { description: Lesson }, 403: { description: COURSE_ACCESS_REQUIRED }, 404: { description: LESSON_NOT_FOUND } }
 *   put:
 *     summary: Update a lesson (Admin)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }, { $ref: '#/components/parameters/LessonId' }]
 *     responses: { 200: { description: Updated } }
 *   delete:
 *     summary: Delete a lesson (Admin)
 *     tags: [Course Catalog]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ $ref: '#/components/parameters/CourseId' }, { $ref: '#/components/parameters/ModuleId' }, { $ref: '#/components/parameters/LessonId' }]
 *     responses: { 200: { description: Deleted } }
 */
router.get("/:id/modules/:moduleId/lessons", optionalAuth, c.listLessons);
router.post("/:id/modules/:moduleId/lessons", ...adminOnly, c.createLesson);
router.get("/:id/modules/:moduleId/lessons/:lessonId", optionalAuth, c.getLesson);
router.put("/:id/modules/:moduleId/lessons/:lessonId", ...adminOnly, c.updateLesson);
router.delete("/:id/modules/:moduleId/lessons/:lessonId", ...adminOnly, c.deleteLesson);

module.exports = router;
