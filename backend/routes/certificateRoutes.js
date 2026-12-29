/*
 * Certificate API (J19).
 *
 *   POST   /api/certificates/generate               issue a certificate (learner or Admin/Instructor)
 *   GET    /api/certificates/user/:userId           a user's certificates ("me" works)
 *   POST   /api/certificates/:id/share              turn on a public share link
 *   DELETE /api/certificates/:id/share              turn the share link off
 *   GET    /api/certificates/shared/:token          public: shared certificate details
 *   GET    /api/certificates/shared/:token/pdf      public: shared certificate PDF
 *   GET    /api/certificates/verify/:certificateNo  public: is this certificate real?
 *   GET    /api/certificates/:certificateNo/download  PDF (signed ?token= link, or signed in)
 *   GET    /api/certificates/eligibility/:enrollmentId
 *   GET    /api/certificates/enrollment/:enrollmentId
 *   GET    /api/certificates/:id                    one certificate (id or certificate number)
 *
 * PDFs are stored in S3 when a bucket is configured (CERTIFICATE_BUCKET /
 * AWS_S3_BUCKET), otherwise in generated/certificates. They are never served
 * as public static files. Learners see only their own certificates; staff
 * (Admin, Instructor, TA) see all.
 */
const express = require("express");

const prisma = require("../config/database");
const { authenticateToken } = require("../middleware/lmsLegacyAccess");
const { getCertificateEligibility } = require("../controllers/certificateController");
const certificates = require("../services/certificateApiService");
const { CertificateError } = require("../services/certificateService");
const { StorageError } = require("../services/certificateStorage");

const router = express.Router();

const userOf = (req) => req.lmsUser || null;

/** Signed in when an Authorization header is sent; anonymous otherwise. */
function optionalAuth(req, res, next) {
    if (!req.headers.authorization) return next();
    return authenticateToken(req, res, next);
}

function handle(fn) {
    return async (req, res, next) => {
        try {
            await fn(req, res, next);
        } catch (error) {
            if (error instanceof CertificateError || error instanceof StorageError) {
                const { status, code, message, field, details } = error;
                return res.status(status).json({ success: false, code, message, ...(field ? { field } : {}), ...(details ? { details } : {}) });
            }
            if (error?.code === "DOWNLOAD_NOT_CONFIGURED") {
                return res.status(503).json({ success: false, code: error.code, message: error.message });
            }
            return next(error);
        }
    };
}

function sendPdf(res, { buffer, filename }, disposition = "attachment") {
    res.set({
        "Content-Type": "application/pdf",
        "Content-Length": String(buffer.length),
        "Content-Disposition": `${disposition}; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
    });
    return res.status(200).end(buffer);
}

/**
 * @swagger
 * tags:
 *   name: Certificates
 *   description: Course certificates - generate, view, download, share and verify (J19)
 */

/**
 * @swagger
 * /api/certificates/generate:
 *   post:
 *     summary: Generate a certificate
 *     description: >
 *       Issues the certificate for an enrollment when the course rules are met
 *       (at least 80% of lessons complete, every required assessment passed,
 *       and course access unlocked). The PDF is created, stored (S3 when
 *       configured) and the learner is emailed a download link. Calling it
 *       again returns the same certificate with `created: false`. Learners can
 *       generate their own; Admin and Instructor can generate for anyone.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [enrollmentId]
 *             properties:
 *               enrollmentId: { type: integer, example: 12 }
 *     responses:
 *       201:
 *         description: Certificate issued (or 200 when it already existed)
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               created: true
 *               data:
 *                 id: 7
 *                 certificateNo: CERT-2026-4F9A1C22B7
 *                 enrollmentId: 12
 *                 studentName: Asha Rao
 *                 courseName: React Fundamentals
 *                 instructorName: Priya Nair
 *                 completionPercentage: 100
 *                 issuedAt: "2026-12-27T10:15:00.000Z"
 *                 status: ISSUED
 *                 downloadUrl: "https://api.thinkz.ai/api/certificates/CERT-2026-4F9A1C22B7/download?token=<signed>"
 *                 downloadUrlExpiresIn: 3600
 *                 verifyUrl: "https://api.thinkz.ai/api/certificates/verify/CERT-2026-4F9A1C22B7"
 *                 share: { active: false }
 *       400: { description: enrollmentId missing or not a positive integer (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Not your enrollment (FORBIDDEN) or course access is locked (PAYMENT_REQUIRED) }
 *       404: { description: Enrollment not found (ENROLLMENT_NOT_FOUND) }
 *       409: { description: "Course or assessment rules not met yet (NOT_ELIGIBLE, with details)" }
 *       503: { description: PDF could not be created or stored (CERTIFICATE_PENDING) }
 */
router.post("/generate", authenticateToken, handle(async (req, res) => {
    const result = await certificates.generate(userOf(req), req.body, req);
    res.status(result.created ? 201 : 200).json({ success: true, created: result.created, data: result.certificate });
}));

/**
 * @swagger
 * /api/certificates/user/{userId}:
 *   get:
 *     summary: List a user's certificates
 *     description: Newest first. Use `me` for the signed-in user. Learners can only list their own; staff can list anyone's.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: userId, required: true, schema: { type: string }, example: me }
 *     responses:
 *       200:
 *         description: The user's certificates
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               user: { id: 5, name: Asha Rao, email: learner@example.com }
 *               total: 1
 *               data:
 *                 - id: 7
 *                   certificateNo: CERT-2026-4F9A1C22B7
 *                   courseName: React Fundamentals
 *                   issuedAt: "2026-12-27T10:15:00.000Z"
 *                   status: ISSUED
 *                   downloadUrl: "https://api.thinkz.ai/api/certificates/CERT-2026-4F9A1C22B7/download?token=<signed>"
 *                   share: { active: true, url: "https://api.thinkz.ai/api/certificates/shared/<token>", views: 3 }
 *       400: { description: userId is not a positive integer or "me" (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Learners can only list their own certificates (FORBIDDEN) }
 *       404: { description: User not found (NOT_FOUND) }
 */
router.get("/user/:userId", authenticateToken, handle(async (req, res) => {
    const result = await certificates.listForUser(userOf(req), req.params.userId, req);
    res.json({ success: true, ...result });
}));

/**
 * @swagger
 * /api/certificates/shared/{token}:
 *   get:
 *     summary: View a shared certificate (public)
 *     description: No sign-in. Shows the holder's name, course and issue date only. Each view is counted.
 *     tags: [Certificates]
 *     parameters:
 *       - { in: path, name: token, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Shared certificate
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 certificateNo: CERT-2026-4F9A1C22B7
 *                 studentName: Asha Rao
 *                 courseName: React Fundamentals
 *                 instructorName: Priya Nair
 *                 completionPercentage: 100
 *                 issuedAt: "2026-12-27T10:15:00.000Z"
 *                 issuer: Thinkz AI
 *                 verified: true
 *                 pdfUrl: "https://api.thinkz.ai/api/certificates/shared/<token>/pdf"
 *                 verifyUrl: "https://api.thinkz.ai/api/certificates/verify/CERT-2026-4F9A1C22B7"
 *       404: { description: "Link invalid, expired or turned off (SHARE_LINK_INVALID)" }
 */
router.get("/shared/:token", handle(async (req, res) => {
    res.json({ success: true, data: await certificates.getShared(req.params.token, req) });
}));

/**
 * @swagger
 * /api/certificates/shared/{token}/pdf:
 *   get:
 *     summary: Shared certificate PDF (public)
 *     tags: [Certificates]
 *     parameters:
 *       - { in: path, name: token, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: The PDF, shown in the browser
 *         content:
 *           application/pdf:
 *             schema: { type: string, format: binary }
 *             example: "%PDF-1.3 ..."
 *       404: { description: "Link invalid, expired or turned off (SHARE_LINK_INVALID)" }
 *       409: { description: PDF missing; it must be generated again (CERTIFICATE_PENDING) }
 */
router.get("/shared/:token/pdf", handle(async (req, res) => {
    sendPdf(res, await certificates.sharedPdf(req.params.token), "inline");
}));

/**
 * @swagger
 * /api/certificates/eligibility/{enrollmentId}:
 *   get:
 *     summary: Check certificate eligibility
 *     description: >
 *       Whether the learner meets the certificate rules (80% of lessons and all
 *       required assessments passed). The learner or staff only.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: enrollmentId, required: true, schema: { type: integer }, example: 12 }
 *     responses:
 *       200:
 *         description: Eligibility
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 enrollmentId: 12
 *                 courseProgress: { totalLessons: 10, completedLessons: 9, completionPercentage: 90, requiredPercentage: 80, requirementMet: true }
 *                 assessments: { total: 2, passed: 2, failed: 0, requiredPercentage: 40, requirementMet: true }
 *                 eligible: true
 *                 status: ELIGIBLE
 *       400: { description: Invalid enrollment ID (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Not your enrollment (FORBIDDEN) }
 *       404: { description: Enrollment not found (ENROLLMENT_NOT_FOUND) }
 */
router.get(
    "/eligibility/:enrollmentId",
    authenticateToken,
    handle(async (req, res, next) => {
        await certificates.assertEnrollmentAccess(userOf(req), req.params.enrollmentId);
        next();
    }),
    getCertificateEligibility
);

/**
 * @swagger
 * /api/certificates/enrollment/{enrollmentId}:
 *   get:
 *     summary: Get the certificate for an enrollment
 *     description: 404 until the certificate has been issued. The learner or staff only.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: enrollmentId, required: true, schema: { type: integer }, example: 12 }
 *     responses:
 *       200:
 *         description: Certificate
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 id: 7
 *                 certificateNo: CERT-2026-4F9A1C22B7
 *                 courseName: React Fundamentals
 *                 status: ISSUED
 *                 downloadUrl: "https://api.thinkz.ai/api/certificates/CERT-2026-4F9A1C22B7/download?token=<signed>"
 *       400: { description: Invalid enrollment ID (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Not your enrollment (FORBIDDEN) }
 *       404: { description: Enrollment or certificate not found (ENROLLMENT_NOT_FOUND / CERTIFICATE_NOT_FOUND) }
 */
router.get("/enrollment/:enrollmentId", authenticateToken, handle(async (req, res) => {
    const enrollment = await certificates.assertEnrollmentAccess(userOf(req), req.params.enrollmentId);
    const certificate = await prisma.certificate.findUnique({ where: { enrollmentId: enrollment.id }, select: { id: true } });
    if (!certificate) throw new CertificateError(404, "CERTIFICATE_NOT_FOUND", "Certificate not found");
    res.json({ success: true, data: await certificates.get(userOf(req), certificate.id, req) });
}));

/**
 * @swagger
 * /api/certificates/verify/{certificateNo}:
 *   get:
 *     summary: Verify a certificate (public)
 *     description: No sign-in. Confirms a certificate number is real and shows who it was issued to.
 *     tags: [Certificates]
 *     parameters:
 *       - { in: path, name: certificateNo, required: true, schema: { type: string }, example: CERT-2026-4F9A1C22B7 }
 *     responses:
 *       200:
 *         description: Valid certificate
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 valid: true
 *                 certificate:
 *                   certificateNo: CERT-2026-4F9A1C22B7
 *                   studentName: Asha Rao
 *                   courseName: React Fundamentals
 *                   issuedAt: "2026-12-27T10:15:00.000Z"
 *                   issuer: Thinkz AI
 *       404: { description: No certificate with this number (CERTIFICATE_NOT_FOUND) }
 */
router.get("/verify/:certificateNo", handle(async (req, res) => {
    res.json({ success: true, data: await certificates.verify(req.params.certificateNo) });
}));

/**
 * @swagger
 * /api/certificates/{certificateNo}/download:
 *   get:
 *     summary: Download the certificate PDF
 *     description: >
 *       Works with the signed `?token=` link from the certificate email or
 *       from `downloadUrl` (no sign-in needed), or when signed in as the
 *       learner or staff. The PDF is streamed by the API; S3 is never public.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }, {}]
 *     parameters:
 *       - { in: path, name: certificateNo, required: true, schema: { type: string }, example: CERT-2026-4F9A1C22B7 }
 *       - { in: query, name: token, required: false, schema: { type: string }, description: Signed download token }
 *     responses:
 *       200:
 *         description: The PDF
 *         content:
 *           application/pdf:
 *             schema: { type: string, format: binary }
 *             example: "%PDF-1.3 ..."
 *       401: { description: "Not signed in and no token (AUTH_REQUIRED), or the token is invalid/expired (DOWNLOAD_LINK_INVALID)" }
 *       403: { description: Not your certificate (FORBIDDEN) }
 *       404: { description: Certificate not found (CERTIFICATE_NOT_FOUND) }
 *       409: { description: PDF not generated yet or missing (CERTIFICATE_PENDING) }
 */
router.get("/:certificateNo/download", optionalAuth, handle(async (req, res) => {
    sendPdf(res, await certificates.download(userOf(req), req.params.certificateNo, req.query.token));
}));

/**
 * @swagger
 * /api/certificates/{id}/share:
 *   post:
 *     summary: Share a certificate
 *     description: >
 *       Turns on a public link anyone can open (details and PDF), plus a
 *       LinkedIn "add to profile" link. An existing link is kept unless
 *       `regenerate: true` or a new `expiresInDays` is sent. The certificate
 *       holder or an admin only.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string }, description: Certificate id or number, example: CERT-2026-4F9A1C22B7 }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               expiresInDays: { type: integer, minimum: 1, maximum: 365, nullable: true, description: Leave out for a link that does not expire }
 *               regenerate: { type: boolean, description: Replace the old link (the old one stops working) }
 *     responses:
 *       201:
 *         description: Share link created (200 when the existing link is returned)
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               created: true
 *               data:
 *                 certificateNo: CERT-2026-4F9A1C22B7
 *                 shareUrl: "https://api.thinkz.ai/api/certificates/shared/<token>"
 *                 pdfUrl: "https://api.thinkz.ai/api/certificates/shared/<token>/pdf"
 *                 linkedInUrl: "https://www.linkedin.com/profile/add?startTask=CERTIFICATION_NAME&name=React+Fundamentals&organizationName=Thinkz+AI&issueYear=2026&issueMonth=12&certUrl=...&certId=CERT-2026-4F9A1C22B7"
 *                 verifyUrl: "https://api.thinkz.ai/api/certificates/verify/CERT-2026-4F9A1C22B7"
 *                 expiresAt: null
 *       400: { description: expiresInDays is not 1-365 (VALIDATION_ERROR) }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Not the holder or an admin (FORBIDDEN) }
 *       404: { description: Certificate not found (CERTIFICATE_NOT_FOUND) }
 *       409: { description: PDF not ready yet (CERTIFICATE_PENDING) }
 *   delete:
 *     summary: Stop sharing a certificate
 *     description: The share link stops working immediately.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string }, example: CERT-2026-4F9A1C22B7 }
 *     responses:
 *       200:
 *         description: Sharing turned off
 *         content:
 *           application/json:
 *             example: { success: true, data: { certificateNo: CERT-2026-4F9A1C22B7, shared: false } }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Not the holder or an admin (FORBIDDEN) }
 *       404: { description: Certificate not found (CERTIFICATE_NOT_FOUND) }
 */
router.post("/:id/share", authenticateToken, handle(async (req, res) => {
    const result = await certificates.share(userOf(req), req.params.id, req.body || {}, req);
    const { created, ...data } = result;
    res.status(created ? 201 : 200).json({ success: true, created, data });
}));

router.delete("/:id/share", authenticateToken, handle(async (req, res) => {
    res.json({ success: true, data: await certificates.unshare(userOf(req), req.params.id) });
}));

/**
 * @swagger
 * /api/certificates/{id}:
 *   get:
 *     summary: Get a certificate
 *     description: By numeric id or certificate number. The learner or staff only.
 *     tags: [Certificates]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string }, example: "7" }
 *     responses:
 *       200:
 *         description: Certificate
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               data:
 *                 id: 7
 *                 certificateNo: CERT-2026-4F9A1C22B7
 *                 enrollmentId: 12
 *                 studentName: Asha Rao
 *                 courseName: React Fundamentals
 *                 completionPercentage: 100
 *                 issuedAt: "2026-12-27T10:15:00.000Z"
 *                 status: ISSUED
 *                 downloadUrl: "https://api.thinkz.ai/api/certificates/CERT-2026-4F9A1C22B7/download?token=<signed>"
 *                 verifyUrl: "https://api.thinkz.ai/api/certificates/verify/CERT-2026-4F9A1C22B7"
 *                 share: { active: false }
 *       401: { description: Not signed in (AUTH_REQUIRED) }
 *       403: { description: Not your certificate (FORBIDDEN) }
 *       404: { description: Certificate not found (CERTIFICATE_NOT_FOUND) }
 */
router.get("/:id", authenticateToken, handle(async (req, res) => {
    res.json({ success: true, data: await certificates.get(userOf(req), req.params.id, req) });
}));

module.exports = router;
